// TES-518, TES-640: the built-in widgets of the project dashboard. Each one loads its own data (the queries the
// dashboard always used, or its server data provider through useWidgetData) and draws itself in the shared WidgetCard;
// ../../components/dashboard/registry.tsx maps the server's widget ids (src/dashboards/widgets/project.ts) to them.
// Widgets with settings (recently edited: rows; API and activity: the period) get the schema's defaults from the
// server, which its data provider applies the same. A helper widget (Tasks, Submissions, API, activity) renders nothing when
// it has nothing to show or its request fails: it never blocks the dashboard. TES-817: on an arranged dashboard
// (useArranged) it keeps its cell instead: a skeleton while it loads, an all-clear line, the error with Retry. Quick links: ./quick-links.tsx.
import { sentenceCase } from '@/lib/labels'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, BarChart3, Clock, History, Inbox, ListChecks, Plus, Send } from 'lucide-react'
import { analyticsApi, analyticsKeys, fmtCount, fmtMs, fmtPct } from '@/lib/analytics' // no charts: stays in the dashboard's chunk
import { activityApi, activityKeys } from '@/lib/activity'
import { useFormSummaries } from '@/lib/forms'
import { useProject } from '@/lib/project'
import { useIssues } from '@/lib/queries'
import { baseId } from '@/lib/schema'
import { useRecentlyEdited } from '@/lib/recently-edited'
import { display } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { inTime } from '@/lib/time'
import { PERIOD_LABEL, useArranged, useWidgetData } from '@/lib/dashboards'
import type { Delivery } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState, StatusBadge } from '@/components/app/common'
import { TaskRowLink } from '@/components/tasks/TaskRowLink'
import { itemHref } from '@/components/inbox/InboxRows' // TES-879
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import { Sparkline, StatGrid, StatTile } from '@/components/dashboard/stats'
import { ActorAvatar, actorName, OutcomeBadge, ViaBadge } from '@/screens/activity/parts'
import { activityBase } from '@/screens/activity/source'
import { TimeAgo } from '@/components/app/TimeAgo'

export { GettingStarted as GettingStartedWidget } from '@/components/onboarding/GettingStarted'

/** How many forms the Submissions widget lists; the rest are one click away in Submissions. */
const TOP_FORMS = 3

/**
 * Documents that cannot be published yet (a required field is empty, a value no longer fits the schema). Nothing while
 * every document can be published, except on an arranged dashboard (TES-817): there it keeps its cell with an all-clear line.
 */
export function PublishBlockersWidget() {
  const p = useProject()
  const arranged = useArranged()
  const issues = useIssues(p.papi, p.pid, p.ds)
  const invalid = issues.data?.documents ?? []
  if (!arranged && !invalid.length) return null
  const typeDef = (name: string) => p.schema.types.find((t) => t.name === name)
  const fieldLabel = (type: string, path: string) => { const f = (typeDef(type) as { fields?: { name: string; title?: string }[] } | undefined)?.fields?.find((x) => x.name === path); return f ? f.title ?? sentenceCase(f.name) : path || 'Document' }
  return (
    <WidgetCard id="dashboard-blockers" title="Cannot be published yet" icon={AlertTriangle} className={invalid.length ? 'border-destructive/40' : undefined}
      hint={invalid.length ? <span className="text-destructive tabular-nums">{invalid.length === 1 ? '1 document' : `${invalid.length} documents`}</span> : undefined}
      loading={issues.isLoading && 2} error={issues.error} onRetry={() => { void issues.refetch() }}
      empty={!invalid.length && 'All clear: every document can be published.'}>
      <div role="alert">
        <p className="text-sm text-muted-foreground">A required field is empty, or a value no longer fits after a schema change. Open a document to fix it.</p>
        <ul className="mt-3 space-y-1.5">
          {invalid.slice(0, 6).map((d) => (
            <li key={d.id}><Link className="group flex items-center gap-2 text-sm" to={p.to('content', d.type, baseId(d.id))}>
              {/* the type and the field by their titles (the report has ids only); the id stays in the tooltip */}
              <span className="shrink-0 font-medium underline-offset-4 group-hover:underline" title={d.id}>{typeDef(d.type)?.title ?? d.type}</span>
              <span className="truncate text-muted-foreground">{d.issues?.[0] ? `${fieldLabel(d.type, d.issues[0].path)}: ${d.issues[0].message}${d.errors > 1 ? ` (+${d.errors - 1} more)` : ''}` : `${d.errors} errors`}</span>
            </Link></li>
          ))}
        </ul>
      </div>
    </WidgetCard>
  )
}

type Settings = { settings?: Record<string, unknown> }
const periodOf = (s: Record<string, unknown> | undefined, def: string) => (typeof s?.period === 'string' && PERIOD_LABEL[s.period] ? s.period : def)

/** The newest edits, one row per document (a draft over its published version counts once), of every type the person reads. */
export function RecentlyEditedWidget({ settings }: Settings) {
  if (settings?.by === 'me') return <MyEditsWidget />
  return <EveryonesEditsWidget settings={settings} />
}

function EveryonesEditsWidget({ settings }: Settings) {
  const p = useProject()
  const only = Array.isArray(settings?.types) && settings.types.length ? new Set(settings.types as string[]) : null // TES-725: the placed widget's types
  const RECENT = typeof settings?.limit === 'number' ? settings.limit : 8
  const { q, types, recent } = useRecentlyEdited(RECENT, only) // lib/recently-edited.ts: shared with the content root (TES-793)
  const empty = !types.length
    ? <EmptyState className="py-2" title="No content types yet" action={p.can('admin') && <Button size="sm" asChild><Link to={p.to('schema')}><Plus />Add a content type</Link></Button>}>{p.can('admin') ? 'Describe what editors fill in: pages, posts, products. An agent can do it for you too.' : 'An admin defines the content types first.'}</EmptyState>
    : !recent.length ? <EmptyState className="py-2" title="Nothing edited yet" action={<Button size="sm" variant="outline" asChild><Link to={p.to('content')}>Open content</Link></Button>}>New and changed documents show up here.</EmptyState>
    : null
  return (
    <WidgetCard id="dashboard-recent" title="Recently edited" icon={Clock} link={types.length ? { to: p.to('content'), label: 'Open content' } : undefined}
      loading={q.isLoading && 5} error={q.error} onRetry={() => q.refetch()} empty={empty} flush>
      <ul className="divide-y">
        {recent.map((d) => {
          const t = types.find((x) => x.name === d.type)
          const Icon = typeIcon(t)
          return (
            <li key={d.id}>
              <Link to={p.to('content', d.type, d.id)} className={widgetRowLinkClass}>
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{display(d.title, p.defaultLocale) || d.id}</span><span className="block truncate text-xs text-muted-foreground">{t?.title ?? d.type} · <TimeAgo date={d.updatedAt} /></span></span>
                <StatusBadge compact status={d.draft && d.pub ? 'changed' : d.draft ? 'draft' : 'published'} />
              </Link>
            </li>
          )
        })}
      </ul>
    </WidgetCard>
  )
}

interface MyEdit { id: string; type: string; typeTitle: string; title: string; updatedAt: string; status: 'draft' | 'changed' | 'published' }

/** TES-817: by "me": the documents the person edited last, from the widget's server data (each one's newest revision). */
function MyEditsWidget() {
  const p = useProject()
  const q = useWidgetData<{ documents: MyEdit[] }>('project', p.pid, 'recently-edited', { dataset: p.ds })
  const docs = q.data?.documents
  return (
    <WidgetCard id="dashboard-recent-mine" title="Your edits" icon={Clock} link={{ to: p.to('content'), label: 'Open content' }} flush
      loading={q.isLoading && 4} error={q.error} onRetry={() => q.refetch()} empty={docs && !docs.length && 'Nothing you edited last yet. Your newest edits show up here.'}>
      <ul className="divide-y" data-testid="dashboard-recent-mine">
        {docs?.map((d) => {
          const Icon = typeIcon(p.schema.types.find((x) => x.name === d.type))
          return (
            <li key={d.id}>
              <Link to={p.to('content', d.type, d.id)} className={widgetRowLinkClass}>
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{d.title}</span><span className="block truncate text-xs text-muted-foreground">{d.typeTitle} · <TimeAgo date={d.updatedAt} /></span></span>
                <StatusBadge compact status={d.status} />
              </Link>
            </li>
          )
        })}
      </ul>
    </WidgetCard>
  )
}

/**
 * Form submissions at a glance, from the Submissions screen's own data (useFormSummaries): how many are new, the forms with the
 * most new ones, and a link to Submissions for the rest. Nothing without forms.
 */
export function SubmissionsWidget() {
  const p = useProject()
  const q = useFormSummaries(p.papi, p.pid, p.ds)
  const forms = q.data ?? []
  const arranged = useArranged()
  if (arranged && (q.isLoading || q.error || !forms.length)) {
    return <WidgetCard id="dashboard-leads" title="Submissions" icon={Inbox} hint="Form submissions" link={{ to: p.to('submissions'), label: 'Open Submissions' }}
      loading={q.isLoading && 2} error={q.error} onRetry={() => { void q.refetch() }} empty="No forms yet. A private type with the form option collects submissions." />
  }
  if (q.isLoading || q.error || !forms.length) return null
  const unread = forms.reduce((n, f) => n + (f.unread ?? 0), 0)
  const top = [...forms].sort((a, b) => (b.unread ?? 0) - (a.unread ?? 0) || b.total - a.total).slice(0, TOP_FORMS)
  const more = forms.length - top.length
  return (
    <WidgetCard id="dashboard-leads" title="Submissions" icon={Inbox} hint="Form submissions" link={{ to: p.to('submissions'), label: 'Open Submissions' }} flush>
      <StatTile testId="dashboard-new-leads" label={unread === 1 ? 'New submission' : 'New submissions'} value={unread.toLocaleString('en')}
        hint={`${forms.length} ${forms.length === 1 ? 'form' : 'forms'}`} />
      <ul className="divide-y border-t">
        {top.map((f) => (
          <li key={f.type}>
            <Link to={p.to('submissions', f.type)} className={widgetRowLinkClass}>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{typeof f.title === 'string' ? f.title : f.type}</span>
              {(f.unread ?? 0) > 0 ? <Badge className="tabular-nums" data-quiet-count="">{f.unread} new</Badge> : <span className="text-xs text-muted-foreground tabular-nums">{f.total} total</span>}
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
        {more > 0 && (
          <li><Link to={p.to('submissions')} className={widgetRowLinkClass + ' text-xs text-muted-foreground hover:text-foreground'} data-testid="dashboard-more-forms">
            <span className="min-w-0 flex-1 truncate">{more} more form{more === 1 ? '' : 's'} in Submissions</span><ArrowRight className="size-3.5 shrink-0" aria-hidden />
          </Link></li>
        )}
      </ul>
    </WidgetCard>
  )
}

/**
 * The project's API over the period (default 7 days): requests, error rate, p95, without the Studio's own requests.
 * TES-849: the requests over the period fill the rest of the card (the timeseries of the same filter), and the error rate
 * and p95 tiles have their line, so a wide or tall card is not empty.
 */
export function ApiWidget({ settings }: Settings) {
  const p = useProject()
  const range = periodOf(settings, '7d')
  const filter = { range, 'not.source': 'studio' }
  const q = useQuery({ queryKey: analyticsKeys.of(p.pid, 'dashboard', filter), queryFn: () => analyticsApi(`/v1/projects/${p.pid}/analytics`).overview(filter), staleTime: 60_000, retry: false })
  const ts = useQuery({ queryKey: analyticsKeys.of(p.pid, 'dashboard-series', filter), queryFn: () => analyticsApi(`/v1/projects/${p.pid}/analytics`).timeseries(filter), staleTime: 60_000, retry: false, enabled: !q.error })
  const arranged = useArranged()
  if (q.error && !arranged) return null
  const t = q.data?.totals
  const ch = q.data?.change
  const pts = ts.data?.points ?? []
  const line = (f: (x: (typeof pts)[number]) => number | null) => (pts.some((x) => x.requests > 0) ? pts.map((x) => f(x) ?? 0) : undefined)
  const requests = line((x) => x.requests)
  return (
    <WidgetCard id="dashboard-analytics" title={`API, ${PERIOD_LABEL[range].toLowerCase()}`} icon={BarChart3} hint="Websites, apps and agents" link={{ to: p.to('analytics'), label: 'Open analytics' }} flush
      error={q.error} onRetry={() => { void q.refetch() }} className="flex flex-col">
      <StatGrid>
        <StatTile label="Requests" value={t && fmtCount(t.requests)} change={ch?.requests} up="neutral" />
        <StatTile label="Error rate" value={t && fmtPct(t.errorRate)} change={ch?.errorRate} up="bad" series={line((x) => (x.requests ? (x.s4 + x.s5) / x.requests : 0))} />
        <StatTile label="p95 latency" value={t && fmtMs(t.p95)} change={ch?.p95} up="bad" series={line((x) => x.p95)} />
      </StatGrid>
      {requests && (
        <div className="flex min-h-24 flex-1 flex-col px-4 pt-3 pb-4 sm:px-5" data-testid="dashboard-api-requests">
          <span className="text-xs text-muted-foreground">Requests over the period</span>
          <Sparkline values={requests} label={`Requests, ${PERIOD_LABEL[range].toLowerCase()}`} className="mt-2 h-auto min-h-14 flex-1" />
        </div>
      )}
    </WidgetCard>
  )
}

/** The project's last five events in the period (default 30 days), each opening its detail (…/activity/<event-id>). */
export function ActivityWidget({ settings }: Settings) {
  const p = useProject()
  const range = periodOf(settings, '30d')
  const q = useQuery({
    queryKey: activityKeys.of(p.pid, 'dashboard', range),
    queryFn: () => activityApi(activityBase('project', p.pid)).list({ range, page: 1, pageSize: 5, sort: 'time', order: 'desc' }),
    staleTime: 30_000, retry: false,
  })
  const arranged = useArranged()
  if (q.error && !arranged) return null
  const items = q.data?.items
  return (
    <WidgetCard id="dashboard-activity" title="Recent activity" icon={History} link={{ to: p.to('activity'), label: 'Open activity' }} flush
      hint={range !== '30d' ? PERIOD_LABEL[range] : undefined}
      loading={!items && !q.error} error={q.error} onRetry={() => { void q.refetch() }} empty={items && !items.length && `Nothing in the ${PERIOD_LABEL[range].toLowerCase()}. Changes by people, agents and automations show up here.`}>
      <ul className="divide-y">
        {items?.map((e) => (
          <li key={e.id}>
            <Link to={`${p.to('activity', e.id)}?range=${range}`} className={widgetRowLinkClass}>
              <ActorAvatar e={e} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{e.summary} <OutcomeBadge e={e} /></span>
                <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"><span className="truncate">{actorName(e)}</span><ViaBadge e={e} drill={false} /></span>
              </span>
              <TimeAgo date={e.ts} className="shrink-0 text-xs text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}

/**
 * C4 (TES-517): the last webhook deliveries of the project (deploy hooks are webhooks): what went out, what waits for
 * more changes, what failed. Admins only (webhooks are); nothing when the project has no webhooks.
 */
export function WebhookDeliveriesWidget() {
  const p = useProject()
  const q = useQuery({
    queryKey: ['deliveries', p.pid, 'dashboard'],
    queryFn: () => p.papi.send<{ deliveries: Delivery[]; total: number }>('/hooks/deliveries', { method: 'GET', query: { pageSize: '6', sort: 'time', order: 'desc' } }),
    staleTime: 15_000, refetchInterval: 30_000, retry: false,
  })
  const arranged = useArranged()
  if (!arranged && (q.error || q.data?.total === 0)) return null
  const items = q.data?.deliveries
  const to = p.to('settings', 'api', 'webhooks')
  return (
    <WidgetCard id="dashboard-webhook-deliveries" title="Webhook deliveries" icon={Send} hint="Deploy hooks and other webhooks" link={{ to, label: 'Open webhooks' }} flush
      loading={!items && !q.error} error={q.error} onRetry={() => { void q.refetch() }}
      empty={items && !items.length && 'Nothing sent yet. A deploy hook sends a delivery when content is published.'}>
      <ul className="divide-y">
        {items?.map((d) => (
          <li key={d.id}>
            <Link to={to} className={widgetRowLinkClass}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{d.webhookName}</span>
                <span className="block truncate text-xs text-muted-foreground">{OPERATION[d.operation] ?? sentenceCase(d.operation.replace(/[._]/g, ' '))}{d.documentId && <> · <span className="font-mono" title={d.documentId}>{d.documentId}</span></>}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5">
                <DeliveryStatus d={d} />
                <TimeAgo date={d.createdAt} className="text-xs text-muted-foreground" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}

/** TES-817: the delivery's operation in words. */
const OPERATION: Record<string, string> = { published: 'Published', unpublished: 'Unpublished', deleted: 'Deleted', submitted: 'Form submitted', test: 'Test delivery', 'schedule.failed': 'Schedule failed', 'profile.updated': 'Profile updated', 'alert.fired': 'Alert fired', 'alert.resolved': 'Alert resolved', 'alert.test': 'Test alert' }

function DeliveryStatus({ d }: { d: Delivery }) {
  if (d.status === 'succeeded') return <Badge variant="secondary" className="font-normal">sent{d.lastStatus ? ` · ${d.lastStatus}` : ''}</Badge>
  if (d.status === 'failed') return <Badge variant="destructive" className="font-normal" title={d.lastError ?? undefined}>failed{d.lastStatus ? ` · ${d.lastStatus}` : ''}</Badge>
  const waiting = d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now()
  return <Badge variant="outline" className="font-normal" title={d.lastError ?? undefined}>{waiting ? `${d.attempts ? 'retry' : 'sends'} ${inTime(d.nextAttemptAt!)}` : 'sending'}</Badge>
}

/** TES-879: one item of the person's Needs you (the Inbox's list): a task, a thread waiting for them, or a direct ask. */
interface NeedsRow { id: string; source: 'task' | 'thread' | 'notification'; kind: string; title: string; summary: string; createdAt: string; expiresAt: string | null; path: string; dataset: string; requestedBy: string | null }

/** TES-879: the person's Needs you, the Inbox's one count and its newest items. Nothing while nothing needs them. */
export function TasksWidget() {
  const p = useProject()
  const q = useWidgetData<{ needs: number; items: NeedsRow[] }>('project', p.pid, 'tasks', { dataset: p.ds, refetchInterval: 60_000 })
  const arranged = useArranged()
  const link = { to: p.to('inbox'), label: 'Open Inbox' }
  if (arranged && (q.isLoading || q.error || !q.data?.needs)) {
    return <WidgetCard id="dashboard-tasks" title="Needs you" icon={ListChecks} link={link}
      loading={q.isLoading && 2} error={q.error} onRetry={() => { void q.refetch() }} empty="All clear: nothing needs you." />
  }
  if (q.isLoading || q.error || !q.data?.needs) return null
  const n = q.data.needs
  return (
    <WidgetCard id="dashboard-tasks" title="Needs you" icon={ListChecks} flush hint={<span className="tabular-nums" data-testid="dashboard-needs-count">{n.toLocaleString('en')} {n === 1 ? 'item' : 'items'}</span>} link={link}>
      <ul className="divide-y" data-testid="dashboard-tasks">
        {q.data.items.map((t) => (
          <li key={t.id}><TaskRowLink task={t} to={itemHref(p.pid, t)} context={t.requestedBy} /></li>
        ))}
      </ul>
    </WidgetCard>
  )
}
