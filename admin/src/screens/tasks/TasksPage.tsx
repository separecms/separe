// 0.17 (WS-C): Tasks, the one queue of everything that waits for a person: drafts AI agents wrote (approve = publish,
// reject = discard), tool calls an agent's policy holds for approval (approve = run it as the agent), and approval steps
// of automations (the automations module), and (TES-528) failed single-document schedules. /tasks/:taskId opens a linked
// automation task. TES-551 (M2): AI agents, the held calls and proposals of custom agents' runs (the agents module).
// TES-771: that tab is the review inbox (components/tasks/ReviewInbox): AI proposals, held calls, agents'
// requests and proposed instructions in one list; ?tab=agents (its old name) still opens it. TES-849: the tab is
// "AI proposals", a noun like the other tabs (Agent drafts, Requests), and not the name of the content types' AI review
// gate (ai.requireHumanReview, whose drafts are Agent drafts). Needs you is the person's Inbox (screens/inbox).
import { Link, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, Inbox, ListChecks } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { agentApi, agentKeys } from '@/lib/agent'
import { tasksApi, taskKeys } from '@/lib/tasks'
import { Button } from '@/components/ui/button'
import { PageTabs } from '@/components/app/PageTabs' // TES-824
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
  const kinds: TaskKind[] = ['draft_review', 'tool_call', ...(agentsOn ? ['ai_call', 'ai_proposal'] as const : []), ...(aiOn || count('ai_instruction') > 0 ? ['ai_instruction'] as const : []), ...(p.moduleOn('knowledge') || count('knowledge_issue') > 0 ? ['knowledge_issue'] as const : []), ...(automationsOn ? ['automation_step'] as const : []), 'schedule_failed']
  return (
    <Page data-testid="tasks-page" outerClassName="[scrollbar-gutter:stable]">
      <PageHeader title="Tasks"
        description="Everything that waits for a person: what AI agents propose and ask for (AI proposals), drafts written by AI agents, agent tool calls that need approval, approval steps of automations, and schedules that failed."
        actions={<>
          <Button variant="outline" size="sm" asChild><Link to={p.to('inbox')} data-testid="tasks-open-inbox"><Inbox />Inbox</Link></Button>
          <Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug('guides/ai-agents.md')}#tasks`}><BookOpen />Guide</Link></Button>
        </>} />
      {/* A view swap starts from a clean URL: the filters of All are its own. */}
      <PageTabs label="Views" testId="tasks-views" testIdPrefix="tasks-tab-" value={tab} onChange={(v) => setParams(v === 'all' ? {} : { tab: v }, { replace: true })}
        tabs={[
          { id: 'all', label: 'All', count: counts.data?.tasks.length },
          { id: 'review', label: 'AI proposals', count: reviewCount },
          { id: 'drafts', label: 'Agent drafts', count: count('draft_review') },
          { id: 'requests', label: 'Requests', count: count('tool_call') },
          ...(automationsOn ? [{ id: 'automations' as const, label: 'Automations', count: count('automation_step') }] : []),
          { id: 'schedules', label: 'Failed schedules', count: count('schedule_failed') },
        ]} />
      {tab === 'all' ? <AllTasks kinds={kinds} open={counts.data?.tasks} /> : tab === 'drafts' ? <ReviewQueue q={reviews} /> : tab === 'requests' ? <ApprovalRequests /> : tab === 'schedules' ? <FailedSchedules /> : tab === 'review' ? <ReviewInbox /> : <AutomationTasks />}
      {!automationsOn && tab === 'automations' && <p className="flex items-center gap-2 text-sm text-muted-foreground"><ListChecks className="size-4" />Automation approvals appear here when the automations module is on.</p>}
    </Page>
  )
}
