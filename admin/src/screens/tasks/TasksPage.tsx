// 0.17 (WS-C): Tasks, the one queue of everything that waits for a person: drafts AI agents wrote (approve = publish,
// reject = discard), tool calls an agent's policy holds for approval (approve = run it as the agent), and approval steps
// of automations (the automations module), and (TES-528) failed single-document schedules. /tasks/:taskId opens a linked
// automation task. TES-551 (M2): AI agents, the held calls and proposals of custom agents' runs (the agents module).
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, Bot, BotMessageSquare, CalendarX2, Hand, ListChecks, Workflow } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { agentApi, agentKeys } from '@/lib/agent'
import { tasksApi, taskKeys } from '@/lib/tasks'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Page, PageHeader } from '@/components/app/common'
import { ReviewQueue } from '@/components/agent/ReviewQueue'
import { ApprovalRequests } from '@/components/agent/ApprovalRequests'
import { AutomationTasks } from '@/components/automations/AutomationTasks'
import { FailedSchedules } from '@/components/tasks/FailedSchedules' // TES-528
import { AgentRunTasks } from '@/components/tasks/AgentRunTasks' // TES-551 (M2)

type Tab = 'drafts' | 'requests' | 'agents' | 'automations' | 'schedules'

export function TasksPage() {
  const p = useProject()
  const { taskId } = useParams()
  const [params, setParams] = useSearchParams()
  const automationsOn = p.moduleOn('automations')
  const counts = useQuery({ queryKey: [...taskKeys.all(p.pid), 'open-by-kind'], queryFn: () => tasksApi(p.pid).list({ status: 'open', limit: 500 }), refetchInterval: 30_000 })
  const reviews = useQuery({ queryKey: agentKeys.reviews(p.pid, p.ds), queryFn: () => agentApi(p.papi).reviews(p.ds), refetchInterval: 30_000 })
  const count = (k: string) => counts.data?.tasks.filter((t) => t.kind === k).length ?? 0
  const agentCount = count('ai_call') + count('ai_proposal')
  // TES-456: schema changes sent from the assistant wait here too, also without the agents module.
  const agentsOn = (p.moduleOn('agents') && p.moduleOn('ai')) || count('ai_proposal') > 0
  const requested = params.get('tab') as Tab | null
  const others = count('draft_review') + count('tool_call') + count('automation_step') + count('schedule_failed')
  const fallback: Tab = agentsOn && agentCount > 0 && !others && !taskId && !params.get('view') ? 'agents'
    : taskId || params.get('view') || (!count('draft_review') && !count('tool_call') && count('automation_step')) ? 'automations' : !count('draft_review') && count('tool_call') ? 'requests'
    : !count('draft_review') && !count('tool_call') && count('schedule_failed') ? 'schedules' : 'drafts'
  const tab: Tab = (requested === 'automations' && !automationsOn) || (requested === 'agents' && !agentsOn) ? 'drafts' : requested ?? (fallback === 'automations' && !automationsOn ? 'drafts' : fallback)
  const badge = (n: number) => (n > 0 ? <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">{n}</Badge> : null)
  return (
    <Page data-testid="tasks-page">
      <PageHeader title="Tasks"
        description="Everything that waits for a person: drafts written by AI agents, agent tool calls that need approval, calls and proposals of custom AI agents, approval steps of automations, and schedules that failed."
        actions={<Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug('guides/ai-agents.md')}#tasks`}><BookOpen />Guide</Link></Button>} />
      <Tabs value={tab} onValueChange={(v) => setParams(v === 'drafts' ? {} : { tab: v }, { replace: true })}>
        <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
          <TabsList className="max-w-none">
            <TabsTrigger value="drafts" className="gap-1.5"><Bot className="size-4" /><span className="sm:hidden">Drafts</span><span className="hidden sm:inline">Agent drafts</span>{badge(count('draft_review'))}</TabsTrigger>
            <TabsTrigger value="requests" className="gap-1.5"><Hand className="size-4" />Requests{badge(count('tool_call'))}</TabsTrigger>
            {agentsOn && <TabsTrigger value="agents" className="gap-1.5" data-testid="tasks-tab-agents"><BotMessageSquare className="size-4" /><span className="sm:hidden">Agents</span><span className="hidden sm:inline">AI agents</span>{badge(agentCount)}</TabsTrigger>}
            {automationsOn && <TabsTrigger value="automations" className="gap-1.5"><Workflow className="size-4" />Automations{badge(count('automation_step'))}</TabsTrigger>}
            <TabsTrigger value="schedules" className="gap-1.5" data-testid="tasks-tab-schedules"><CalendarX2 className="size-4" /><span className="sm:hidden">Failed</span><span className="hidden sm:inline">Failed schedules</span>{badge(count('schedule_failed'))}</TabsTrigger>
          </TabsList>
        </div>
      </Tabs>
      {tab === 'drafts' ? <ReviewQueue q={reviews} /> : tab === 'requests' ? <ApprovalRequests /> : tab === 'schedules' ? <FailedSchedules /> : tab === 'agents' ? <AgentRunTasks /> : <AutomationTasks />}
      {!automationsOn && tab === 'automations' && <p className="flex items-center gap-2 text-sm text-muted-foreground"><ListChecks className="size-4" />Automation approvals appear here when the automations module is on.</p>}
    </Page>
  )
}
