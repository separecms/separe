// 0.17 (WS-C): Tasks, the one queue of everything that waits for a person: drafts AI agents wrote (approve = publish,
// reject = discard), tool calls an agent's policy holds for approval (approve = run it as the agent), and approval steps
// of automations (the automations module), and (TES-528) failed single-document schedules. /tasks/:taskId opens a linked
// automation task. TES-551 (M2): AI agents, the held calls and proposals of custom agents' runs (the agents module).
// TES-771: that tab is Needs you, the review inbox (components/tasks/ReviewInbox): AI proposals, held calls, agents'
// requests and proposed instructions in one list; ?tab=agents (its old name) still opens it.
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, ListChecks } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { agentApi, agentKeys } from '@/lib/agent'
import { tasksApi, taskKeys } from '@/lib/tasks'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Page, PageHeader } from '@/components/app/common'
import { ReviewQueue } from '@/components/agent/ReviewQueue'
import { ApprovalRequests } from '@/components/agent/ApprovalRequests'
import { AutomationTasks } from '@/components/automations/AutomationTasks'
import { FailedSchedules } from '@/components/tasks/FailedSchedules' // TES-528
import { ReviewInbox, REVIEW_KINDS } from '@/components/tasks/ReviewInbox' // TES-771
import { AllTasks } from '@/components/tasks/AllTasks' // TES-779
import type { TaskKind } from '@/lib/tasks'

// TES-779: the tabs are views of the queue: All (every open task, with the list header) first, then one per kind.
type Tab = 'all' | 'review' | 'drafts' | 'requests' | 'automations' | 'schedules'

export function TasksPage() {
  const p = useProject()
  const { taskId } = useParams()
  const [params, setParams] = useSearchParams()
  const automationsOn = p.moduleOn('automations')
  const counts = useQuery({ queryKey: [...taskKeys.all(p.pid), 'open-by-kind'], queryFn: () => tasksApi(p.pid).list({ status: 'open', limit: 500 }), refetchInterval: 30_000 })
  const reviews = useQuery({ queryKey: agentKeys.reviews(p.pid, p.ds), queryFn: () => agentApi(p.papi).reviews(p.ds), refetchInterval: 30_000 })
  const count = (k: string) => counts.data?.tasks.filter((t) => t.kind === k).length ?? 0
  const reviewCount = REVIEW_KINDS.reduce((n, k) => n + count(k), 0)
  // TES-456: schema changes sent from the assistant wait here too, also without the agents module.
  const agentsOn = (p.moduleOn('agents') && p.moduleOn('ai')) || count('ai_proposal') > 0
  const aiOn = p.moduleOn('ai')
  const asked = params.get('tab')
  const requested = (asked === 'agents' ? 'review' : asked) as Tab | null // TES-771: the tab's old name
  // A link to an automation task (/tasks/:taskId, ?view=) opens the Automations view; else All.
  const fallback: Tab = taskId || params.get('view') ? 'automations' : 'all'
  const tab: Tab = (requested === 'automations' && !automationsOn) ? 'all' : requested ?? (fallback === 'automations' && !automationsOn ? 'all' : fallback)
  const kinds: TaskKind[] = ['draft_review', 'tool_call', ...(agentsOn ? ['ai_call', 'ai_proposal'] as const : []), ...(aiOn || count('ai_instruction') > 0 ? ['ai_instruction'] as const : []), ...(automationsOn ? ['automation_step'] as const : []), 'schedule_failed']
  const n = (k: number) => <span className="ml-1 font-normal text-muted-foreground tabular-nums">{k}</span>
  return (
    <Page data-testid="tasks-page">
      <PageHeader title="Tasks"
        description="Everything that waits for a person: what AI agents propose and ask for (Needs you), drafts written by AI agents, agent tool calls that need approval, approval steps of automations, and schedules that failed."
        actions={<Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug('guides/ai-agents.md')}#tasks`}><BookOpen />Guide</Link></Button>} />
      {/* A view swap starts from a clean URL: the filters of All are its own. */}
      <Tabs value={tab} onValueChange={(v) => setParams(v === 'all' ? {} : { tab: v }, { replace: true })}>
        <div className="overflow-x-auto">
          <TabsList variant="line" className="h-8 max-w-none" aria-label="Views" data-testid="tasks-views">
            <TabsTrigger value="all" className="text-xs" data-testid="tasks-tab-all">All{n(counts.data?.tasks.length ?? 0)}</TabsTrigger>
            <TabsTrigger value="review" className="text-xs" data-testid="tasks-tab-review">Needs you{n(reviewCount)}</TabsTrigger>
            <TabsTrigger value="drafts" className="text-xs">Agent drafts{n(count('draft_review'))}</TabsTrigger>
            <TabsTrigger value="requests" className="text-xs">Requests{n(count('tool_call'))}</TabsTrigger>
            {automationsOn && <TabsTrigger value="automations" className="text-xs">Automations{n(count('automation_step'))}</TabsTrigger>}
            <TabsTrigger value="schedules" className="text-xs" data-testid="tasks-tab-schedules">Failed schedules{n(count('schedule_failed'))}</TabsTrigger>
          </TabsList>
        </div>
      </Tabs>
      {tab === 'all' ? <AllTasks kinds={kinds} open={counts.data?.tasks} /> : tab === 'drafts' ? <ReviewQueue q={reviews} /> : tab === 'requests' ? <ApprovalRequests /> : tab === 'schedules' ? <FailedSchedules /> : tab === 'review' ? <ReviewInbox /> : <AutomationTasks />}
      {!automationsOn && tab === 'automations' && <p className="flex items-center gap-2 text-sm text-muted-foreground"><ListChecks className="size-4" />Automation approvals appear here when the automations module is on.</p>}
    </Page>
  )
}
