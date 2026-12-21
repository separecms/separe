// TES-819: the cards of the second batch of project widgets (src/dashboards/widgets/project-ops.ts): AI runs, agent
// goals, automation runs, comments waiting for you, AI spend and email delivery. They are made for digests first and
// are in the dashboard builder's catalogue (none is on the default dashboard). Each card shows the widget's data as
// get_widget_data returns it; the server's route checks decide what a viewer sees.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Bot, CircleDollarSign, MailWarning, MessageSquareReply, Target, Workflow } from 'lucide-react'
import { useProject } from '@/lib/project'
import { PERIOD_LABEL, useWidgetData } from '@/lib/dashboards'
import { docPath } from '@/lib/links'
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
const num = (n: number) => n.toLocaleString('en')
const Row = ({ to, title, sub, badge, at }: { to: string; title: string; sub?: string | null; badge?: ReactNode; at?: string }) => (
  <li><Link to={to} className={widgetRowLinkClass}>
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{title}</span>{sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}</span>
    {badge}
    {at && <TimeAgo date={at} className="shrink-0 text-xs text-muted-foreground" />}
  </Link></li>
)

// ------------------------------------------------------------------------------------------------ AI runs
interface RunsData { period: string; total: number; succeeded: number; failed: number; waiting: number; running: number; costUsd: number; flagged: { id: string; status: string; stopped?: string | null; agent: string | null; report: string | null; createdAt: string }[] }

export function AiRunsWidget() {
  const p = useProject()
  const q = useProjectWidget<RunsData>('ai-runs')
  const d = q.data
  return (
    <WidgetCard id="dashboard-ai-runs" title="AI runs" icon={Bot} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: `${p.to('settings', 'ai', 'calls')}?show=runs`, label: 'Open runs' }} loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div data-testid="dashboard-ai-runs-body">
          <StatGrid columns={4}>
            <StatTile label="Done" value={num(d.succeeded)} />
            <StatTile label="Failed" value={<span className={d.failed ? 'text-destructive' : undefined}>{num(d.failed)}</span>} />
            <StatTile label="Waiting" value={num(d.waiting)} to={d.waiting ? tasksTo(p.to, 'review') : undefined} />
            <StatTile label="Cost" value={usd(d.costUsd)} />
          </StatGrid>
          {d.flagged.length ? (
            <ul className="divide-y border-t">
              {d.flagged.map((r) => <Row key={r.id} to={p.to('settings', 'ai', 'calls', r.id)} title={r.agent ?? 'Assistant'} sub={r.report} at={r.createdAt}
                badge={<Badge variant={r.status === 'waiting' || r.stopped ? 'outline' : 'destructive'} className="font-normal">{r.status === 'waiting' ? 'waiting' : r.stopped ? 'stopped at a limit' : 'failed'}</Badge>} />)}
            </ul>
          ) : <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">{d.total ? 'No run failed or waits for a person.' : 'No AI runs in the period.'}</p>}
        </div>
      )}
    </WidgetCard>
  )
}

// ------------------------------------------------------------------------------------------------ goals
interface GoalsData { period: string; checked: number; needWork: { agent: string; agentSlug: string; goal: string; missing: number; examined: number; status: string; fixRunId: string | null; at: string; sample: string[] }[] }

export function AiGoalsWidget() {
  const p = useProject()
  const q = useProjectWidget<GoalsData>('ai-goals')
  const d = q.data
  return (
    <WidgetCard id="dashboard-ai-goals" title="Agent goals" icon={Target} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: p.to('settings', 'ai', 'agents'), label: 'Open agents' }} loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}
      empty={d && !d.needWork.length && (d.checked ? `${num(d.checked)} goal${d.checked === 1 ? '' : 's'} checked: nothing to fix.` : 'No goal was checked in the period.')}>
      <ul className="divide-y" data-testid="dashboard-ai-goals-list">
        {d?.needWork.map((g) => <Row key={`${g.agentSlug}-${g.goal}`} to={p.to('settings', 'ai', 'agents', g.agentSlug)} title={g.goal} sub={[g.agent, g.sample.join(', ')].filter(Boolean).join(' · ')} at={g.at}
          badge={<Badge variant={g.status === 'error' ? 'destructive' : 'outline'} className="font-normal tabular-nums">{g.status === 'error' ? 'check failed' : `${num(g.missing)} of ${num(g.examined)}`}</Badge>} />)}
      </ul>
    </WidgetCard>
  )
}

// ------------------------------------------------------------------------------------------------ automations
interface AutomationsData { period: string; failed: number; runs: { id: string; automationId: string; automation: string; status: string; error: string | null; startedAt: string }[]; paused: { id: string; title: string; reason: string; at: string }[] }

export function AutomationRunsWidget() {
  const p = useProject()
  const q = useProjectWidget<AutomationsData>('automation-runs')
  const d = q.data
  return (
    <WidgetCard id="dashboard-automation-runs" title="Automation runs" icon={Workflow} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: p.to('automations'), label: 'Open automations' }} loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}
      empty={d && !d.failed && !d.paused.length && 'No run failed, and no automation is paused.'}>
      <ul className="divide-y" data-testid="dashboard-automation-runs-list">
        {d?.paused.map((a) => <Row key={a.id} to={p.to('automations', a.id)} title={a.title} sub={a.reason} at={a.at} badge={<Badge variant="outline" className="font-normal">paused</Badge>} />)}
        {d?.runs.map((r) => <Row key={r.id} to={p.to('automations', r.automationId, 'runs', r.id)} title={r.automation} sub={r.error} at={r.startedAt}
          badge={<Badge variant="destructive" className="font-normal">{r.status === 'timed_out' ? 'timed out' : 'failed'}</Badge>} />)}
      </ul>
    </WidgetCard>
  )
}

// ------------------------------------------------------------------------------------------------ comments
interface AwaitingData { total: number; threads: { id: string; documentId: string; documentType: string; documentTitle: string | null; reason: 'mention' | 'reply' | null; author: string | null; excerpt: string; at: string }[] }

export function CommentsAwaitingWidget() {
  const p = useProject()
  const q = useProjectWidget<AwaitingData>('comments-awaiting')
  const d = q.data
  return (
    <WidgetCard id="dashboard-comments-awaiting" title="Comments waiting for you" icon={MessageSquareReply} flush loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}
      hint={d?.total ? <span className="tabular-nums">{num(d.total)} waiting</span> : undefined}
      empty={d && !d.threads.length && 'No thread waits for your answer.'}>
      <ul className="divide-y" data-testid="dashboard-comments-awaiting-list">
        {d?.threads.map((t) => <Row key={t.id} to={docPath(p.to, t.documentType, String(t.documentId).replace(/^drafts\./, ''))} at={t.at}
          title={`${t.author ?? 'Someone'} ${t.reason === 'reply' ? 'replied' : 'mentioned you'}${t.documentTitle ? ` in ${t.documentTitle}` : ''}`} sub={t.excerpt} />)}
      </ul>
    </WidgetCard>
  )
}

// ------------------------------------------------------------------------------------------------ AI spend
interface SpendData { period: string; calls: number; costUsd: number; errors: number; previousCostUsd: number | null; byFeature: { feature: string; costUsd: number; calls: number }[]; byAgent: { name: string; costUsd: number; calls: number }[]; budget: { period: string; spentUsd: number; limitUsd: number | null; over: boolean } | null }

export function AiSpendWidget() {
  const p = useProject()
  const q = useProjectWidget<SpendData>('ai-spend')
  const d = q.data
  const change = d && d.previousCostUsd ? (d.costUsd - d.previousCostUsd) / d.previousCostUsd : null
  return (
    <WidgetCard id="dashboard-ai-spend" title="AI spend" icon={CircleDollarSign} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: p.to('settings', 'ai', 'usage'), label: 'Open usage' }} loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div data-testid="dashboard-ai-spend-body">
          <StatGrid columns={3}>
            <StatTile label="Cost" value={usd(d.costUsd)} change={change} up="bad" />
            <StatTile label="AI calls" value={num(d.calls)} hint={d.errors ? `${num(d.errors)} failed` : undefined} />
            <StatTile label="Budget" value={d.budget?.limitUsd ? <span className={d.budget.over ? 'text-destructive' : undefined}>{usd(d.budget.spentUsd)}</span> : 'None'} hint={d.budget?.limitUsd ? `of ${usd(d.budget.limitUsd)} this ${d.budget.period}` : undefined} />
          </StatGrid>
          {d.byFeature.some((f) => f.costUsd > 0) ? (
            <ul className="divide-y border-t text-sm">
              {d.byFeature.filter((f) => f.costUsd > 0).map((f) => <li key={f.feature} className="flex justify-between gap-3 px-4 py-2 sm:px-5"><span className="truncate">{f.feature.charAt(0).toUpperCase() + f.feature.slice(1)}</span><span className="shrink-0 tabular-nums text-muted-foreground">{usd(f.costUsd)} · {num(f.calls)} calls</span></li>)}
            </ul>
          ) : <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">No AI spend in the period.</p>}
        </div>
      )}
    </WidgetCard>
  )
}

// ------------------------------------------------------------------------------------------------ email
interface EmailData { period: string; sent: number; failed: number; bounced: number; complained: number; queued: number; messages: { id: string; status: string; subject: string; to: string; error: string | null; createdAt: string }[] }

export function EmailDeliveryWidget() {
  const p = useProject()
  const q = useProjectWidget<EmailData>('email-delivery')
  const d = q.data
  return (
    <WidgetCard id="dashboard-email-delivery" title="Email delivery" icon={MailWarning} flush hint={d ? PERIOD_LABEL[d.period] : undefined}
      link={{ to: p.to('email'), label: 'Open the email log' }} loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div data-testid="dashboard-email-delivery-body">
          <StatGrid columns={3}>
            <StatTile label="Sent" value={num(d.sent)} />
            <StatTile label="Failed" value={<span className={d.failed ? 'text-destructive' : undefined}>{num(d.failed)}</span>} />
            <StatTile label="Bounced" value={num(d.bounced)} hint={d.complained ? `${num(d.complained)} complaints` : undefined} />
          </StatGrid>
          {d.messages.length ? (
            <ul className="divide-y border-t">
              {d.messages.map((m) => <Row key={m.id} to={p.to('email', 'log', m.id)} title={m.subject || '(no subject)'} sub={[m.to, m.error].filter(Boolean).join(' · ')} at={m.createdAt}
                badge={<Badge variant="destructive" className="font-normal">{m.status}</Badge>} />)}
            </ul>
          ) : <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">Every email of the period went out.</p>}
        </div>
      )}
    </WidgetCard>
  )
}
