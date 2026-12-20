// TES-817: the project widgets the purpose templates place (src/dashboards/templates.ts): Content at a glance, Coming
// up, Comments for you, Website, Knowledge bases and AI agents. Each one draws what its server data provider returns
// (useWidgetData: the same an agent reads with get_widget_data) in the shared WidgetCard, with loading, error and empty
// states; the server shows each one only where its module and the viewer's permissions allow
// (src/dashboards/widgets/project.ts). ../../components/dashboard/registry.tsx maps the ids to them.
import { Link } from 'react-router'
import { AtSign, Bot, BookOpen, CalendarClock, Globe, LayoutList } from 'lucide-react'
import { useProject } from '@/lib/project'
import { PERIOD_LABEL, useWidgetData } from '@/lib/dashboards'
import { TONE_TEXT } from '@/lib/tone'
import { docPath } from '@/lib/links'
import { ago, formatDate, fullDate } from '@/lib/time'
import { Badge } from '@/components/ui/badge'
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import { StatGrid, StatTile } from '@/components/dashboard/stats'
import { TimeAgo } from '@/components/app/TimeAgo'
import { tasksTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

function useProjectWidget<T>(widget: string) {
  const p = useProject()
  return useWidgetData<T>('project', p.pid, widget, { dataset: p.ds })
}
const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en')}`

interface StatsData { period: string; types: { type: string; title: string; total: number; published: number; drafts: number; created: number; change: number | null; series: number[] }[] }

/** Stat tiles per document type: documents, published and drafts, created in the period with its change and curve. */
export function ContentStatsWidget() {
  const p = useProject()
  const q = useProjectWidget<StatsData>('content-stats')
  const d = q.data
  return (
    <WidgetCard id="dashboard-content-stats" title="Content at a glance" icon={LayoutList} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: p.to('content'), label: 'Open content' }} loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}
      empty={d && !d.types.length && 'No document types you can read yet.'}>
      {d && (
        <StatGrid columns={d.types.length >= 6 ? 6 : d.types.length >= 4 ? 4 : d.types.length === 1 ? 1 : d.types.length === 2 ? 2 : 3}>
          {d.types.map((t) => (
            <StatTile key={t.type} testId="dashboard-content-stat" to={p.to('content', t.type)} label={t.title} value={t.total.toLocaleString('en')}
              hint={`${t.published.toLocaleString('en')} published · ${t.drafts.toLocaleString('en')} drafts · ${t.created.toLocaleString('en')} new`}
              change={t.change} up="good" series={t.created ? t.series : undefined} />
          ))}
        </StatGrid>
      )}
    </WidgetCard>
  )
}

interface UpcomingData { entries: { id: string; kind: string; status: string; at: string; date: string; allDay: boolean; title: string; type: string | null; typeTitle: string | null; documentId: string | null }[]; total: number }
const KIND: Record<string, string> = { publish: 'Publishes', unpublish: 'Unpublishes', release: 'Release', planned: 'Planned' }

/** Scheduled publishes, releases and planned dates of the next 7 days. */
export function UpcomingWidget() {
  const p = useProject()
  const q = useProjectWidget<UpcomingData>('upcoming')
  const d = q.data
  const day = (iso: string) => formatDate(iso, { weekday: 'short', day: 'numeric', month: 'short' })
  return (
    <WidgetCard id="dashboard-upcoming" title="Coming up" icon={CalendarClock} flush hint="Next 7 days" link={{ to: p.to('calendar'), label: 'Open calendar' }}
      loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}
      empty={d && !d.entries.length && 'Nothing scheduled or planned for the next 7 days.'}>
      <ul className="divide-y" data-testid="dashboard-upcoming-list">
        {d?.entries.map((e) => (
          <li key={e.id}>
            <Link to={e.documentId && e.type ? docPath(p.to, e.type, e.documentId) : p.to('calendar')} className={widgetRowLinkClass}>
              <span className="w-20 shrink-0 text-xs text-muted-foreground tabular-nums" title={fullDate(e.at)}>{day(e.at)}</span>
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{e.title}</span><span className="block truncate text-xs text-muted-foreground">{[KIND[e.kind] ?? e.kind, e.typeTitle].filter(Boolean).join(' · ')}</span></span>
              {e.status === 'failed' && <Badge variant="destructive" className="font-normal">failed</Badge>}
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}

interface CommentsData { unread: number; notifications: { id: string; reason: string; createdAt: string; excerpt: string; author: string | null; document: { id: string; type: string; title: string } | null; discussion: { id: string; title: string } | null }[] }
const REASON: Record<string, string> = { mention: 'mentioned you', reply: 'replied', text_mention: 'mentioned you in the text', note: 'updated a note you follow' }

/** The person's unread mentions and replies. */
export function CommentsForYouWidget() {
  const p = useProject()
  const q = useProjectWidget<CommentsData>('comments-for-you')
  const d = q.data
  return (
    <WidgetCard id="dashboard-comments-for-you" title="Comments for you" icon={AtSign} flush loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}
      hint={d?.unread ? <span className="tabular-nums">{d.unread.toLocaleString('en')} unread</span> : undefined}
      empty={d && !d.notifications.length && 'Nothing waits for you. Mentions and replies show up here.'}>
      <ul className="divide-y" data-testid="dashboard-comments-list">
        {d?.notifications.map((n) => (
          <li key={n.id}>
            <Link to={n.document ? docPath(p.to, n.document.type, n.document.id) : n.discussion ? p.to('discussions', n.discussion.id) : p.to()} className={widgetRowLinkClass}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm"><span className="font-medium">{n.author ?? 'Someone'}</span> {REASON[n.reason] ?? n.reason}{n.document || n.discussion ? <> in <span className="font-medium">{n.document?.title ?? n.discussion?.title}</span></> : null}</span>
                {n.excerpt && <span className="block truncate text-xs text-muted-foreground">{n.excerpt}</span>}
              </span>
              <TimeAgo date={n.createdAt} className="shrink-0 text-xs text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}

interface SiteData { sites: { id: string; name: string; url: string }[]; preview: boolean; lastPublish: { id: string; type: string; at: string; title: string } | null; lastDelivery: { webhook: string | null; status: string; lastStatus: number | null; createdAt: string; error: string | null } | null }

/** The websites, the last publish and the last deploy hook delivery. */
export function SiteStatusWidget() {
  const p = useProject()
  const q = useProjectWidget<SiteData>('site-status')
  const d = q.data
  const admin = p.can('admin')
  return (
    <WidgetCard id="dashboard-site-status" title="Website" icon={Globe} loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}
      link={admin ? { to: p.to('settings', 'websites'), label: 'Open websites' } : undefined}>
      {d && (
        <div className="space-y-3 text-sm" data-testid="dashboard-site-status-body">
          {d.sites.length ? (
            <ul className="space-y-1">
              {d.sites.map((s) => (
                <li key={s.id} className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{s.name}</span>
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className="truncate text-muted-foreground hover:text-foreground hover:underline">{s.url.replace(/^https?:\/\//, '')}<span className="sr-only"> (opens in a new tab)</span></a>
                </li>
              ))}
            </ul>
          ) : <p className="text-muted-foreground">{admin ? 'No website yet. Add the site that shows this content in Settings › Websites.' : 'No website is set up yet.'}</p>}
          <dl className="grid grid-cols-2 gap-3">
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Last publish</dt>
              <dd className="truncate font-medium">{d.lastPublish ? <Link to={docPath(p.to, d.lastPublish.type, d.lastPublish.id)} className="hover:underline" title={fullDate(d.lastPublish.at)}>{d.lastPublish.title}</Link> : 'Nothing published yet'}</dd>
              {d.lastPublish && <dd className="text-xs text-muted-foreground">{ago(d.lastPublish.at)}</dd>}</div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">{admin ? 'Last deploy hook' : 'Preview'}</dt>
              {admin ? (d.lastDelivery
                ? <><dd className="truncate font-medium">{d.lastDelivery.webhook ?? 'Webhook'} <Badge variant={d.lastDelivery.status === 'failed' ? 'destructive' : 'secondary'} className="font-normal">{d.lastDelivery.status === 'succeeded' ? 'sent' : d.lastDelivery.status}</Badge></dd><dd className="text-xs text-muted-foreground">{ago(d.lastDelivery.createdAt)}</dd></>
                : <dd className="text-muted-foreground">None sent yet</dd>)
                : <dd className="font-medium">{d.preview ? 'Set up' : 'Not set up'}</dd>}</div>
          </dl>
          {admin && <p className="text-xs text-muted-foreground">Preview {d.preview ? 'is set up' : 'is not set up yet'}.</p>}
        </div>
      )}
    </WidgetCard>
  )
}

interface KnowledgeData { total: number; bases: { id: string; name: string; dataset: string; entries: number | null; stale: number | null }[] }

/** Each knowledge base with its entries and the stale ones. */
export function KnowledgeWidget() {
  const p = useProject()
  const q = useProjectWidget<KnowledgeData>('knowledge')
  const d = q.data
  return (
    <WidgetCard id="dashboard-knowledge" title="Knowledge bases" icon={BookOpen} flush link={{ to: p.to('knowledge'), label: 'Open knowledge' }}
      loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}
      empty={d && !d.bases.length && (p.can('admin') ? 'No knowledge base yet. Set one up in Knowledge › Settings: agents then read its entries.' : 'No knowledge base yet.')}>
      {d && !!d.bases.length && (
        <StatGrid columns={d.bases.length >= 4 ? 4 : d.bases.length === 1 ? 1 : d.bases.length === 2 ? 2 : 3}>
          {d.bases.map((b) => (
            <StatTile key={b.id} testId="dashboard-knowledge-base" to={p.to('knowledge')} label={b.name} value={b.entries === null ? '—' : b.entries.toLocaleString('en')}
              hint={b.entries === null ? 'You cannot read its dataset' : b.stale ? <span className={TONE_TEXT.warn}>{b.stale} stale: a source changed or is gone</span> : `entries · all current`} />
          ))}
        </StatGrid>
      )}
    </WidgetCard>
  )
}

interface AgentsData { period: string; total: number; done: number; failed: number; waiting: number; running: number; last: { id: string; status: string; agent: string | null; task: string | null; createdAt: string; costUsd: number }[]; budget: { period: string; spentUsd: number; limitUsd: number | null; over: boolean } | null }
const RUN: Record<string, string> = { succeeded: 'done', failed: 'failed', timed_out: 'timed out', waiting: 'waiting', running: 'running', queued: 'queued', cancelled: 'cancelled' }

/** The agents' background runs in the period, the last three, and the spend against the budget. */
export function AgentActivityWidget() {
  const p = useProject()
  const q = useProjectWidget<AgentsData>('agent-activity')
  const d = q.data
  return (
    <WidgetCard id="dashboard-agent-activity" title="AI agents" icon={Bot} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: p.to('settings', 'ai', 'runs'), label: 'Open runs' }} loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div data-testid="dashboard-agent-activity-body">
          <StatGrid columns={d.budget ? 4 : 3}>
            <StatTile label="Done" value={d.done.toLocaleString('en')} />
            <StatTile label="Failed" value={<span className={d.failed ? 'text-destructive' : undefined}>{d.failed.toLocaleString('en')}</span>} />
            <StatTile label="Waiting for you" value={d.waiting.toLocaleString('en')} to={d.waiting ? tasksTo(p.to, 'review') : undefined} />
            {d.budget && <StatTile label="AI spend" value={usd(d.budget.spentUsd)} hint={d.budget.limitUsd ? `of ${usd(d.budget.limitUsd)} this ${d.budget.period}` : 'no budget set'} />}
          </StatGrid>
          {d.last.length ? (
            <ul className="divide-y border-t">
              {d.last.map((r) => (
                <li key={r.id}><Link to={p.to('settings', 'ai', 'runs', r.id)} className={widgetRowLinkClass}>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{r.agent ?? 'Agent'}</span><span className="block truncate text-xs text-muted-foreground">{r.task ?? ''}</span></span>
                  <Badge variant={r.status === 'failed' || r.status === 'timed_out' ? 'destructive' : r.status === 'waiting' ? 'outline' : 'secondary'} className="font-normal">{RUN[r.status] ?? r.status}</Badge>
                  <TimeAgo date={r.createdAt} className="shrink-0 text-xs text-muted-foreground" />
                </Link></li>
              ))}
            </ul>
          ) : <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">No background runs in the period.</p>}
        </div>
      )}
    </WidgetCard>
  )
}
