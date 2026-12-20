// TES-281 (0.10), 0.17 (WS-C): the automation section of Tasks. Approval tasks created by automations' `approval` steps:
// the ones the signed-in person may decide (assignees, owners, admins), all open tasks for people with automations:read,
// and closed ones. Approve or reject with a comment and the task's form; the waiting run continues.
import { useEffect, useMemo } from 'react'
import { Link, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { ListChecks } from 'lucide-react'
import { TaskTabHeader, matchesSearch, useTaskTabView } from '@/components/tasks/TaskTabHeader'
import { useProject } from '@/lib/project'
import { display } from '@/lib/preview'
import { useTask, useTasks, type AutomationTask, type TaskFilter, type TaskRecord } from '@/lib/automations'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DecideDialog, TaskCard, TaskSection, useAutomationTitles, useDecide, useDocRefs } from '@/components/automations/TaskViews'
import { useProjectMembers } from '@/lib/queries'

type View = 'mine' | 'all' | 'closed'
const CLOSED: AutomationTask['status'][] = ['approved', 'rejected', 'expired', 'cancelled']

export function AutomationTasks({ view: forced }: { view?: 'mine' | 'all' | 'closed' } = {}) {
  const p = useProject()
  const params0 = useParams()
  const taskId = params0.taskId?.startsWith('step:') ? params0.taskId.slice(5) : params0.taskId
  const [params, setParams] = useSearchParams()
  const reader = p.can('automations:read')
  // TES-879: in the Inbox's All tasks (?tab=tasks&view=automations); `show` picks For me, All open or Closed.
  const view: View = forced ?? (params.get('show') === 'closed' ? 'closed' : params.get('show') === 'all' && reader ? 'all' : 'mine')
  const setView = (v: View) => setParams((cur) => { const n = new URLSearchParams(cur); n.set('tab', 'tasks'); n.set('view', 'automations'); if (v === 'mine') n.delete('show'); else n.set('show', v); return n }, { replace: true })

  const mineQ = useTasks(p.pid, { status: ['open'], mine: true, limit: 100 })
  const filter: TaskFilter = view === 'all' ? { status: ['open'], limit: 100 } : view === 'closed' ? { status: CLOSED, mine: !reader, limit: 50 } : { status: ['open'], mine: true, limit: 100 }
  const q = useTasks(p.pid, filter, view !== 'mine')
  const list = view === 'mine' ? mineQ : q
  const mine = useMemo(() => new Set((mineQ.data?.tasks ?? []).map((t) => t.id)), [mineQ.data])
  // A linked task (from a run, a notification or an email) that is not in the current list is shown on its own above it.
  const linked = useTask(p.pid, taskId)
  const search = useTaskTabView() // TES-796: the tab's list header
  const titles0 = useAutomationTitles()
  const tasks = (list.data?.tasks ?? []).filter((t) => matchesSearch(search.q, t.title, t.description, titles0.get(t.automationId)))
  const extra = linked.data && !tasks.some((t) => t.id === linked.data!.id) ? linked.data : null
  const titles = titles0
  const members = useProjectMembers(p.pid)
  const docs = useDocRefs([...tasks, ...(extra ? [extra] : [])].map((t) => t.documentId ?? ''))
  const decide = useDecide()

  // Scroll a linked task into view (it is highlighted).
  useEffect(() => {
    if (!taskId) return
    const t = setTimeout(() => document.getElementById(`task-${taskId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80)
    return () => clearTimeout(t)
  }, [taskId, list.data, linked.data])

  const card = (t: AutomationTask) => (
    <TaskCard key={t.id} task={t} doc={t.documentId ? docs.data?.get(t.documentId) : undefined} automationTitle={titles.get(t.automationId)} members={members.data}
      canDecide={(t as TaskRecord).canDecide ?? mine.has(t.id)} onDecide={decide.open} highlight={t.id === taskId} />
  )
  const notAvailable = (list.error as { status?: number } | null)?.status === 404

  return (
    <div className="space-y-4" data-testid="automation-tasks">
      {!forced && (
        // TES-796: the list header of the views of All tasks, the Show filter first.
        <TaskTabHeader id="tasks-automations" view={search} noun="task" count={list.isLoading ? undefined : tasks.length} placeholder="Search task, automation…"
          refresh={{ onRefresh: () => { void list.refetch() }, fetching: list.isFetching }}
          intro="Approval steps of automations: a run waits here until someone decides."
          show={(
            <ToggleGroup type="single" size="sm" variant="outline" value={view} onValueChange={(v) => v && setView(v as View)} aria-label="Show automation tasks">
              <ToggleGroupItem value="mine" className="px-3 text-xs">For me</ToggleGroupItem>
              {reader && <ToggleGroupItem value="all" className="px-3 text-xs">All open</ToggleGroupItem>}
              <ToggleGroupItem value="closed" className="px-3 text-xs">Closed</ToggleGroupItem>
            </ToggleGroup>
          )} />
      )}
        {extra && <TaskSection title="Linked task"><ul className="space-y-2">{card(extra)}</ul></TaskSection>}
        {notAvailable ? <EmptyState icon={ListChecks} title="Tasks are not available" variant="card">This server does not have approval tasks yet (Separe 0.10 or later).</EmptyState>
          : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
          : list.isLoading ? <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
          : !tasks.length && search.q ? <NoMatches query={search.q} onClear={() => search.clearAll()} />
          : !tasks.length ? (
            <EmptyState icon={ListChecks} title={view === 'closed' ? 'No closed tasks yet' : view === 'all' ? 'No open tasks' : 'Nothing waits for you'} variant="card">
              {view === 'closed' ? 'Approved, rejected, expired and cancelled tasks appear here.'
                : <>When an automation reaches an <strong>Approval</strong> step, it creates a task here for its assignees and waits. {reader && <Link className="underline underline-offset-2" to={p.to('automations')}>Build one in Automations</Link>}</>}
            </EmptyState>
          ) : (
            <ul className="space-y-2" data-testid="task-list" aria-label={view === 'closed' ? 'Closed tasks' : 'Open tasks'}>{tasks.map(card)}</ul>
          )}
        
      <DecideDialog task={decide.state?.task ?? null} decision={decide.state?.decision ?? 'approved'} onOpenChange={(o) => !o && decide.close()}
        automationTitle={decide.state ? titles.get(decide.state.task.automationId) : undefined}
        docTitle={decide.state?.task.documentId ? display(docs.data?.get(decide.state.task.documentId)?.title, p.defaultLocale) || undefined : undefined} />
    </div>
  )
}
