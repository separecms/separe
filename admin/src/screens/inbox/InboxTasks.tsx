// TES-879: All tasks, a tab of the Inbox (?tab=tasks): the project's one queue of everything that waits for a person.
// 0.17 (WS-C) built it as its own screen: drafts AI agents wrote (TES-931: approve keeps the change, reject undoes it, publish is its own step), tool calls an
// agent's policy holds for approval (approve = run it as the agent), approval steps of automations (the automations
// module) and planned publishing that waits (TES-981) or failed (TES-528). TES-551 (M2), TES-771, TES-849: AI proposals gathers the held
// calls and proposals of custom agents' runs, agents' requests and proposed instructions. TES-779: All lists every
// open task with the list header; the other views are one kind each, picked with the View control (`view` in the URL).
// /inbox/tasks/:taskId opens a linked automation task, highlighted in the Automations view.
import { useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { ListChecks } from 'lucide-react'
import { useProject } from '@/lib/project'
import { agentApi, agentKeys } from '@/lib/agent'
import { tasksApi, taskKeys, type TaskKind } from '@/lib/tasks'
import { tasksTo, type TasksView } from '@/lib/inbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ReviewQueue } from '@/components/agent/ReviewQueue'
import { ApprovalRequests } from '@/components/agent/ApprovalRequests'
import { AutomationTasks } from '@/components/automations/AutomationTasks'
import { PlannedPublishing } from '@/components/tasks/PlannedPublishing' // TES-528, TES-981
import { ReviewInbox, REVIEW_KINDS } from '@/components/tasks/ReviewInbox' // TES-771
import { PublishReviews } from '@/components/tasks/PublishReviews' // TES-584
import { AllTasks } from '@/components/tasks/AllTasks' // TES-779

const VIEWS: TasksView[] = ['all', 'review', 'drafts', 'requests', 'automations', 'schedules', 'publishing']

export function InboxTasks() {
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
  const asked = params.get('view') as TasksView | null
  // A link to an automation task (/inbox/tasks/:taskId) opens the Automations view; else All.
  const requested: TasksView = asked && VIEWS.includes(asked) ? asked : taskId ? 'automations' : 'all'
  const view: TasksView = requested === 'automations' && !automationsOn ? 'all' : requested
  // TES-584: only where a rule asked for a review (or somebody opens its address).
  const publishing = count('publish_review') > 0 || view === 'publishing'
  const kinds: TaskKind[] = [...(publishing ? ['publish_review'] as const : []), 'draft_review', 'tool_call', ...(agentsOn ? ['ai_call', 'ai_proposal'] as const : []), ...(aiOn || count('ai_instruction') > 0 ? ['ai_instruction'] as const : []), ...(automationsOn ? ['automation_step'] as const : []), 'publish_waiting', 'schedule_failed']
  const options: { id: TasksView; label: string; count?: number }[] = [
    { id: 'all', label: 'All', count: counts.data?.tasks.length },
    ...(publishing ? [{ id: 'publishing' as const, label: 'Reviews before publishing', count: count('publish_review') }] : []),
    { id: 'review', label: 'AI proposals', count: reviewCount },
    { id: 'drafts', label: 'Agent drafts', count: count('draft_review') },
    { id: 'requests', label: 'Requests', count: count('tool_call') },
    ...(automationsOn ? [{ id: 'automations' as const, label: 'Automations', count: count('automation_step') }] : []),
    { id: 'schedules', label: 'Planned publishing', count: count('publish_waiting') + count('schedule_failed') },
  ]
  // A view swap starts from a clean URL: the filters of each view are its own (and an automation task's address goes).
  const navigate = useNavigate()
  const pick = (v: string) => { if (taskId) navigate(tasksTo(p.to, v as TasksView), { replace: true }); else setParams(v === 'all' ? { tab: 'tasks' } : { tab: 'tasks', view: v }, { replace: true }) }
  return (
    <div className="space-y-3" data-testid="inbox-tasks">
      <div className="flex items-center gap-2">
        <span id="tasks-view-label" className="text-sm text-muted-foreground">View</span>
        <Select value={view} onValueChange={pick}>
          <SelectTrigger size="sm" className="min-w-48" aria-labelledby="tasks-view-label" data-testid="tasks-view">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.id} value={o.id} data-testid={`tasks-view-${o.id}`}>
                <span className="flex-1">{o.label}</span>
                {o.count !== undefined && o.count > 0 && <span className="ml-3 text-xs text-muted-foreground tabular-nums">{o.count}</span>}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {view === 'all' ? <AllTasks kinds={kinds} open={counts.data?.tasks} /> : view === 'drafts' ? <ReviewQueue q={reviews} /> : view === 'requests' ? <ApprovalRequests /> : view === 'schedules' ? <PlannedPublishing /> : view === 'publishing' ? <PublishReviews /> : view === 'review' ? <ReviewInbox /> : <AutomationTasks />}
      {!automationsOn && requested === 'automations' && <p className="flex items-center gap-2 text-sm text-muted-foreground"><ListChecks className="size-4" />Automation approvals appear here when the automations module is on.</p>}
    </div>
  )
}
