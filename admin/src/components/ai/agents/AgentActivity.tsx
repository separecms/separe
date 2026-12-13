// TES-772: "What it did" on an agent's page: its runs of the last 7 days (how many, the share that succeeded among the
// finished ones, what they cost) and its latest runs, each with its status, report line and cost, linking to the run.
// From GET …/ai/agents/:id (activity): project admins see every run of the agent, other people the runs they started.
// Also the plain one-line summary of what the agent may do (role, autonomy, budget) at the top of its status strip.
import { Link } from 'react-router'
import { ChevronRight, History } from 'lucide-react'
import { useProject } from '@/lib/project'
import { fmtUsd } from '@/lib/ai-governance'
import { AUTONOMY_LABEL, ROLE_LABEL, type AgentView } from '@/lib/ai-agents'
import { EmptyState, SectionCard } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Button } from '@/components/ui/button'
import { RunStatusBadge } from './parts'
import { ReportLine } from '../runs/RunReport'
import { runPath } from '../runs/RunTimeline'

/** What the agent may do, in one line: its role, how far it goes alone, and its budget. */
export function mayDoLine(a: Pick<AgentView, 'role' | 'autonomy' | 'requireApproval' | 'budget' | 'limits'>): string {
  const role = a.role ? `${ROLE_LABEL[a.role]} role` : null
  const waits = a.requireApproval.length ? `; ${a.requireApproval.length === 1 ? a.requireApproval[0] : `${a.requireApproval.length} kinds of calls`} ${a.requireApproval.length === 1 ? 'waits' : 'wait'} for a person` : ''
  const autonomy = a.autonomy === 'suggest' ? `${AUTONOMY_LABEL.suggest}: it proposes changes, a person applies them`
    : a.autonomy === 'auto' ? `${AUTONOMY_LABEL.auto}: it acts on its own${waits}` : `${AUTONOMY_LABEL.approve}: it writes drafts${waits}`
  const budget = a.budget ? `${fmtUsd(a.budget.limitUsd)} a ${a.budget.period}` : 'the project’s budget'
  return [role, autonomy, `${budget}, at most ${fmtUsd(a.limits.maxRunUsd)} a run`].filter(Boolean).join(' · ')
}

export function AgentActivity({ agent }: { agent: AgentView }) {
  const p = useProject()
  const act = agent.activity
  if (!act) return null
  const runsTo = `${p.to('settings', 'ai', 'calls')}?show=runs&agent=${encodeURIComponent(agent.slug)}`
  const finished = act.runs - act.active
  return (
    <SectionCard title="What it did" description={p.can('admin') ? 'Its runs of the last 7 days, and its latest runs.' : 'The runs you started in the last 7 days, and your latest runs of it.'}
      actions={<Button variant="ghost" size="sm" asChild><Link to={runsTo} data-testid="agent-activity-all"><History />All runs</Link></Button>} bodyClassName="px-0 py-0 sm:px-0">
      <div data-testid="agent-activity" data-runs={act.runs}>
        <dl className="grid grid-cols-2 divide-x divide-y border-b sm:grid-cols-4 sm:divide-y-0">
          <Stat label={`Runs, ${act.days} days`} testId="agent-activity-runs">{act.runs}{act.active > 0 && <span className="ml-1 text-xs font-normal text-muted-foreground">{act.active} active</span>}</Stat>
          <Stat label="Succeeded" testId="agent-activity-success">
            {act.successRate === null ? <span className="text-muted-foreground">–</span> : `${Math.round(act.successRate * 100)}%`}
            {finished > 0 && <span className="ml-1 text-xs font-normal text-muted-foreground">{act.succeeded} of {finished}</span>}
          </Stat>
          <Stat label="Failed or cancelled" testId="agent-activity-failed">{act.failed + act.cancelled}</Stat>
          <Stat label={`Cost, ${act.days} days`} testId="agent-activity-cost">{fmtUsd(act.costUsd)}</Stat>
        </dl>
        {act.recent.length === 0
          ? <EmptyState size="compact" title="No runs yet" className="py-6">Run it from the header, from an automation or with start_ai_run over MCP; its runs show here.</EmptyState>
          : (
            <ul className="divide-y" aria-label="Latest runs" data-testid="agent-activity-recent">
              {act.recent.map((r) => (
                <li key={r.id} data-testid="agent-activity-run" data-id={r.id} data-status={r.status}>
                  <Link to={runPath(p.to, r.id)} className="flex min-w-0 items-center gap-3 px-4 py-2.5 outline-none hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5">
                    <RunStatusBadge status={r.status} className="shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm" title={r.task}>{r.task || 'No task text'}</span>
                      <span className="block min-w-0 text-xs text-muted-foreground"><ReportLine outcome={r.report.outcome} line={r.report.line} className="max-w-full" /></span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                      <span className="block">{fmtUsd(r.costUsd)}</span>
                      <TimeAgo date={r.createdAt} className="block" />
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </div>
    </SectionCard>
  )
}

function Stat({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5 px-4 py-3 sm:px-5" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base font-semibold tabular-nums">{children}</dd>
    </div>
  )
}
