// TES-890: the Inbox outside projects (/inbox): the calls of agents that act on an organization or the server, not in one
// project, and wait for a person. The people who administer that level decide them here; the same calls are in Needs you
// of the projects they open (src/inbox/service.ts), which link here. ?task=<id> shows one (emails and agents link it).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Hand, ListChecks } from 'lucide-react'
import { Link } from 'react-router'
import { ApiError } from '@/lib/api'
import { docSlug } from '@/lib/docs'
import { levelLabel, outsideTasksApi, outsideTasksKey, type OutsideTask } from '@/lib/approvals'
import { useSearchParams } from '@/lib/search-params'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, PageHeader } from '@/components/app/common'
import { ApprovalQueue } from '@/components/agent/ApprovalQueue'
import { HeldCallCard, useCallDecision } from '@/components/agent/ApprovalRequests'
import { InstanceShell } from '@/screens/identity/Shell'

export function OutsideInboxPage() {
  const [params, setParams] = useSearchParams()
  const qc = useQueryClient()
  const one = params.get('task')
  const { busy, run } = useCallDecision<OutsideTask>(outsideTasksApi.decide, () => {
    void qc.invalidateQueries({ queryKey: outsideTasksKey })
    void qc.invalidateQueries({ queryKey: ['inbox'] }) // a project's Needs you counts them too
  })
  const card = (t: OutsideTask) => <HeldCallCard t={t} busy={busy} onDecide={(v) => void run(t, v)} where={levelLabel(t.level)} />
  return (
    <InstanceShell wide>
      <div className="space-y-6" data-testid="outside-inbox">
        <PageHeader title="Inbox" description="Agents' calls that act on an organization or the server and wait for you. What waits in a project is in that project's Inbox."
          actions={<Button variant="ghost" size="sm" asChild><Link to={`/help/${docSlug('guides/approvals.md')}`}><BookOpen />Guide</Link></Button>} />
        {one ? <OneTask id={one} card={card} onAll={() => setParams({})} /> : <Waiting card={card} />}
      </div>
    </InstanceShell>
  )
}

function OneTask({ id, card, onAll }: { id: string; card: (t: OutsideTask) => React.ReactNode; onAll: () => void }) {
  const q = useQuery({ queryKey: [...outsideTasksKey, 'one', id], queryFn: () => outsideTasksApi.get(id), retry: false })
  const all = <Button variant="outline" size="sm" onClick={onAll} data-testid="outside-inbox-all"><ListChecks />Everything that waits</Button>
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyState icon={Hand} title="Request not found" variant="card" action={all} data-testid="outside-inbox-missing">It does not exist, or the people who administer its organization or the server decide it.</EmptyState>
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-24 rounded-lg" aria-busy="true" aria-label="Loading the request" />
  return <div className="space-y-3">{card(q.data)}{all}</div>
}

function Waiting({ card }: { card: (t: OutsideTask) => React.ReactNode }) {
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const q = useQuery({ queryKey: [...outsideTasksKey, filter], queryFn: () => outsideTasksApi.list(filter), refetchInterval: 30_000 })
  const tasks = q.data?.tasks ?? []
  return (
    <ApprovalQueue testId="outside-tasks" filter={filter} waiting="open" onFilter={setFilter}
      intro="A call waits because the agent's connection asks first, an approval rule covers it, or the change always needs a person."
      error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={tasks.length}
      empty={{ icon: Hand, waiting: 'Nothing needs you', all: 'No requests yet', testId: 'outside-tasks-empty', text: 'When an agent asks to create a project, change an organization or change a server setting, the call waits here for an administrator, who also gets an email.' }}>
      {tasks.map((t) => <li key={t.id}>{card(t)}</li>)}
    </ApprovalQueue>
  )
}
