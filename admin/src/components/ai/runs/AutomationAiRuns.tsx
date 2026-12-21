// TES-772: the AI runs an automation run started (its ai.agent steps), on the automation run page: each with its report
// line and its steps as the one run timeline, folded until opened, with a link to the run's own page. A run you may not
// read (people see the AI runs they started; project admins every run) says so instead. Shown while the AI and agents
// modules are on.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Bot, ChevronRight } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { fmtUsd } from '@/lib/ai-governance'
import { aiAgentKeys, aiRunsApi, isActive, useRunEvents } from '@/lib/ai-agents'
import { SectionCard, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { RunStatusBadge } from '../agents/parts'
import { ReportLine } from './RunReport'
import { RunTimeline, RunTimelineSkeleton, runPath } from './RunTimeline'

/** The AI run ids of an automation run's ai.agent steps, in step order. */
export function aiRunIds(steps: { type: string; output?: unknown }[]): string[] {
  const ids = steps.flatMap((s) => {
    const id = s.type === 'ai.agent' && s.output && typeof s.output === 'object' ? (s.output as { runId?: unknown }).runId : undefined
    return typeof id === 'string' ? [id] : []
  })
  return [...new Set(ids)]
}

export function AutomationAiRuns({ steps }: { steps: { type: string; output?: unknown }[] }) {
  const p = useProject()
  const ids = aiRunIds(steps)
  if (!ids.length || !p.moduleOn('ai') || !p.moduleOn('agents')) return null
  return (
    <SectionCard title={ids.length === 1 ? 'AI run' : <>AI runs <span className="font-normal text-muted-foreground tabular-nums">{ids.length}</span></>} description="What the agent did in its steps: the run's report and timeline." bodyClassName="space-y-3">
      <div className="space-y-3" data-testid="automation-ai-runs">{ids.map((id) => <AiRunItem key={id} id={id} />)}</div>
    </SectionCard>
  )
}

function AiRunItem({ id }: { id: string }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: aiAgentKeys.run(p.pid, id), queryFn: () => aiRunsApi(p.pid).get(id), retry: false })
  useRunEvents(p.pid, q.data && isActive(q.data.run.status) ? [id] : [], () => { void q.refetch() })
  if (q.error) {
    const hidden = q.error instanceof ApiError && q.error.status === 404
    return hidden
      ? <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground" data-testid="automation-ai-run" data-state="hidden">An AI run you cannot open: people see the AI runs they started, project admins every run.</p>
      : <ErrorState size="compact" title="The AI run could not be loaded" error={q.error} onRetry={() => q.refetch()} />
  }
  if (!q.data) return <RunTimelineSkeleton />
  const r = q.data.run
  return (
    <div className="min-w-0 rounded-lg border" data-testid="automation-ai-run" data-id={id} data-status={r.status}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <Bot className="size-4 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden />
        <Link to={runPath(p.to, id)} className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline" data-testid="automation-ai-run-link">{r.agent?.name ?? 'A deleted agent'}</Link>
        <RunStatusBadge status={r.status} stopped={r.stopped} />
        <span className="text-xs text-muted-foreground tabular-nums">{fmtUsd(r.costUsd)}</span>
        <button type="button" className="ml-auto inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="automation-ai-run-toggle">
          <ChevronRight className={cn('size-3 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />{open ? 'Hide the steps' : 'Show the steps'}
        </button>
      </div>
      {q.data.report && <p className="border-t px-3 py-1.5 text-xs text-muted-foreground"><ReportLine outcome={q.data.report.outcome} line={q.data.report.line} /></p>}
      {open && <div className="border-t px-3 py-2"><RunTimeline d={q.data} depth={1} /></div>}
    </div>
  )
}
