// TES-518, TES-640: the built-in widgets of the project dashboard. Each one loads its own data (the queries the
// dashboard always used, or its server data provider through useWidgetData) and draws itself in the shared WidgetCard;
// ../../components/dashboard/registry.tsx maps the server's widget ids (src/dashboards/widgets/project.ts) to them.
// Widgets with settings (recently edited: rows; API and activity: the period) get the schema's defaults from the
// server, which its data provider applies the same. A helper widget (Tasks, Submissions, API, activity) renders nothing when
// it has nothing to show or its request fails: it never blocks the dashboard. Quick links: ./quick-links.tsx.
import { useMemo } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, BarChart3, Clock, History, Inbox, ListChecks, Plus, Send } from 'lucide-react'
import { analyticsApi, analyticsKeys, fmtCount, fmtMs, fmtPct } from '@/lib/analytics' // no charts: stays in the dashboard's chunk
import { activityApi, activityKeys } from '@/lib/activity'
import { useFormSummaries } from '@/lib/forms'
import { useProject } from '@/lib/project'
import { qk, useIssues } from '@/lib/queries'
import { documentTypes, baseId, isDraftId } from '@/lib/schema'
import { titleSelectExpr, display } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { ago, inTime } from '@/lib/time'
import { PERIOD_LABEL, useWidgetData } from '@/lib/dashboards'
import type { Delivery } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, StatusBadge } from '@/components/app/common'
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import { ActorAvatar, actorName, OutcomeBadge, ViaBadge } from '@/screens/activity/parts'
import { activityBase } from '@/screens/activity/source'
import { TimeAgo } from '@/components/app/TimeAgo'

export { GettingStarted as GettingStartedWidget } from '@/components/onboarding/GettingStarted'

/** How many forms the Submissions widget lists; the rest are one click away in Submissions. */
const TOP_FORMS = 3

/** Documents that cannot be published yet (a required field is empty, a value no longer fits the schema). */
export function PublishBlockersWidget() {
  const p = useProject()
  const issues = useIssues(p.papi, p.pid, p.ds)
  const invalid = issues.data?.documents ?? []
  if (!invalid.length) return null
  const typeDef = (name: string) => p.schema.types.find((t) => t.name === name)
  const fieldLabel = (type: string, path: string) => { const f = (typeDef(type) as { fields?: { name: string; title?: string }[] } | undefined)?.fields?.find((x) => x.name === path); return f ? f.title ?? f.name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()) : path || 'Document' }
  return (
    <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4" data-testid="dashboard-blockers">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{invalid.length === 1 ? '1 document cannot be published yet' : `${invalid.length} documents cannot be published yet`}</p>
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
      </div>
    </div>
  )
}

interface RecentRow { _id: string; _type: string; _updatedAt: string; title: unknown }

type Settings = { settings?: Record<string, unknown> }
const periodOf = (s: Record<string, unknown> | undefined, def: string) => (typeof s?.period === 'string' && PERIOD_LABEL[s.period] ? s.period : def)

/** The newest edits, one row per document (a draft over its published version counts once), of every type the person reads. */
export function RecentlyEditedWidget({ settings }: Settings) {
  const p = useProject()
  const only = Array.isArray(settings?.types) && settings.types.length ? new Set(settings.types as string[]) : null // TES-725: the placed widget's types
  const types = documentTypes(p.schema).filter((t) => p.canReadType(t.name) && (!only || only.has(t.name))) // the person's type scope
  const RECENT = typeof settings?.limit === 'number' ? settings.limit : 8
  const q = useQuery({
    queryKey: [...qk.overview(p.pid, p.ds), p.schemaVersion, types.map((t) => t.name).join(','), RECENT],
    queryFn: async (): Promise<RecentRow[]> => {
      if (!types.length) return []
      const run = (title: string) => p.papi.query<RecentRow[]>(p.ds, `*[_type in $types] | order(_updatedAt desc)[0...${RECENT * 2}]{_id, _type, _updatedAt, "title": ${title}}`, { types: types.map((t) => t.name), lang: p.defaultLocale }, 'raw', 'studio.dashboard.recent')
      return (await run(titleSelectExpr(types)).catch(() => run('_id'))) ?? []
    },
  })
  const recent = useMemo(() => {
    const groups = new Map<string, { id: string; type: string; updatedAt: string; title: unknown; draft: boolean; pub: boolean }>()
    for (const d of q.data ?? []) {
      const id = baseId(d._id)
      const g = groups.get(id) ?? { id, type: d._type, updatedAt: d._updatedAt, title: d.title, draft: false, pub: false }
      if (isDraftId(d._id)) { g.draft = true; g.title = d.title } else g.pub = true
      if (d._updatedAt > g.updatedAt) g.updatedAt = d._updatedAt
      groups.set(id, g)
    }
    return [...groups.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, RECENT)
  }, [q.data, RECENT])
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
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{display(d.title, p.defaultLocale) || d.id}</span><span className="block truncate text-xs text-muted-foreground">{t?.title ?? d.type} · {ago(d.updatedAt)}</span></span>
                <StatusBadge compact status={d.draft && d.pub ? 'changed' : d.draft ? 'draft' : 'published'} />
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
  if (q.isLoading || q.error || !forms.length) return null
  const unread = forms.reduce((n, f) => n + (f.unread ?? 0), 0)
  const top = [...forms].sort((a, b) => (b.unread ?? 0) - (a.unread ?? 0) || b.total - a.total).slice(0, TOP_FORMS)
  const more = forms.length - top.length
  return (
    <WidgetCard id="dashboard-leads" title="Submissions" icon={Inbox} hint="Form submissions" link={{ to: p.to('submissions'), label: 'Open Submissions' }} flush>
      <p className="px-4 pt-4 pb-3 sm:px-5" data-testid="dashboard-new-leads">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{unread}</span>
        <span className="ml-2 text-sm text-muted-foreground">{unread === 1 ? 'new submission' : 'new submissions'}</span>
      </p>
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

/** The project's API over the period (default 7 days): requests, error rate, p95, without the Studio's own requests. */
export function ApiWidget({ settings }: Settings) {
  const p = useProject()
  const range = periodOf(settings, '7d')
  const q = useQuery({ queryKey: analyticsKeys.of(p.pid, 'dashboard', { range, 'not.source': 'studio' }), queryFn: () => analyticsApi(`/v1/projects/${p.pid}/analytics`).overview({ range, 'not.source': 'studio' }), staleTime: 60_000, retry: false })
  if (q.error) return null
  const t = q.data?.totals
  const ch = q.data?.change
  const delta = (v: number | null | undefined, badUp: boolean) => v == null || Math.abs(v) < 0.005 ? null
    : <span className={v > 0 === badUp ? 'text-red-700 dark:text-red-400' : badUp ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}>{v > 0 ? '+' : ''}{Math.round(v * 1000) / 10}%</span>
  const stats: [string, string, React.ReactNode][] = [
    ['Requests', t ? fmtCount(t.requests) : '', delta(ch?.requests, false)],
    ['Error rate', t ? fmtPct(t.errorRate) : '', delta(ch?.errorRate, true)],
    ['p95 latency', t ? fmtMs(t.p95) : '', delta(ch?.p95, true)],
  ]
  return (
    <WidgetCard id="dashboard-analytics" title={`API, ${PERIOD_LABEL[range].toLowerCase()}`} icon={BarChart3} hint="Websites, apps and agents" link={{ to: p.to('analytics'), label: 'Open analytics' }} flush>
      <dl className="grid grid-cols-3 divide-x">
        {stats.map(([l, v, d]) => (
          <div key={l} className="min-w-0 px-4 py-3 sm:px-5">
            <dt className="truncate text-xs text-muted-foreground">{l}</dt>
            <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold tabular-nums">{t ? v : <Skeleton className="h-6 w-14" />}{d && <span className="text-xs font-normal">{d}</span>}</dd>
          </div>
        ))}
      </dl>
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
  if (q.error) return null
  const items = q.data?.items
  return (
    <WidgetCard id="dashboard-activity" title="Recent activity" icon={History} link={{ to: p.to('activity'), label: 'Open activity' }} flush
      hint={range !== '30d' ? PERIOD_LABEL[range] : undefined}
      loading={!items} empty={items && !items.length && `Nothing in the ${PERIOD_LABEL[range].toLowerCase()}. Changes by people, agents and automations show up here.`}>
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
  if (q.error || q.data?.total === 0) return null
  const items = q.data?.deliveries
  const to = p.to('settings', 'api', 'webhooks')
  return (
    <WidgetCard id="dashboard-webhook-deliveries" title="Webhook deliveries" icon={Send} hint="Deploy hooks and other webhooks" link={{ to, label: 'Open webhooks' }} flush loading={!items}>
      <ul className="divide-y">
        {items?.map((d) => (
          <li key={d.id}>
            <Link to={to} className={widgetRowLinkClass}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{d.webhookName}</span>
                <span className="block truncate text-xs text-muted-foreground"><span className="font-mono">{d.operation}</span>{d.documentId && <> · <span className="font-mono">{d.documentId}</span></>}</span>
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

function DeliveryStatus({ d }: { d: Delivery }) {
  if (d.status === 'succeeded') return <Badge variant="secondary" className="font-normal">sent{d.lastStatus ? ` · ${d.lastStatus}` : ''}</Badge>
  if (d.status === 'failed') return <Badge variant="destructive" className="font-normal" title={d.lastError ?? undefined}>failed{d.lastStatus ? ` · ${d.lastStatus}` : ''}</Badge>
  const waiting = d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now()
  return <Badge variant="outline" className="font-normal" title={d.lastError ?? undefined}>{waiting ? `${d.attempts ? 'retry' : 'sends'} ${inTime(d.nextAttemptAt!)}` : 'sending'}</Badge>
}

interface TaskRow { id: string; kind: string; title: string; summary: string; createdAt: string; requestedBy: string | null }

/** Open tasks the person may decide. Nothing while none waits. */
export function TasksWidget() {
  const p = useProject()
  const q = useWidgetData<{ open: number; waiting: number; complete: boolean; tasks: TaskRow[] }>('project', p.pid, 'tasks', { dataset: p.ds, refetchInterval: 60_000 })
  if (q.isLoading || q.error || !q.data?.waiting) return null
  const n = q.data.waiting
  return (
    <WidgetCard id="dashboard-tasks" title="Tasks for you" icon={ListChecks} flush hint={<span className="tabular-nums">{q.data.complete ? '' : 'At least '}{n.toLocaleString('en')} {n === 1 ? 'task' : 'tasks'} to decide</span>} link={{ to: p.to('tasks'), label: 'Open tasks' }}>
      <ul className="divide-y" data-testid="dashboard-tasks">
        {q.data.tasks.map((t) => (
          <li key={t.id}>
            <Link to={p.to('tasks', t.id)} className={widgetRowLinkClass}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{t.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{[t.requestedBy, t.summary].filter(Boolean).join(' · ')}</span>
              </span>
              <TimeAgo date={t.createdAt} className="shrink-0 text-xs text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}
