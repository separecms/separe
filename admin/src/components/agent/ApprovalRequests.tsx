// WS-O (TES-204): tool calls agents asked to run that need a person's decision ("require approval" in their policy).
// Approving runs the call as the agent (re-checked now); the approver must be allowed to do the same thing.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, Clock, Hand, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { agentApi, agentKeys, type ApprovalRequest } from '@/lib/agent'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ApprovalBadge, ApprovalCard, ApprovalQueue, CallArgs, HIDDEN_ARGS } from './ApprovalQueue'
import { CallPreview, EffectBadges, callHeadline, type To } from './CallPreview'
import { matchesSearch, useTaskTabView } from '@/components/tasks/TaskTabHeader'

export function ApprovalRequests() {
  const p = useProject()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'pending' | 'all'>('pending')
  const q = useQuery({ queryKey: agentKeys.approvals(p.pid, filter), queryFn: () => agentApi(p.papi).approvals(filter === 'pending' ? 'pending' : undefined), refetchInterval: 30_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const decide = async (a: ApprovalRequest, verdict: 'approve' | 'reject') => {
    if (verdict === 'approve' && !(await confirmDialog({ title: a.preview?.headline ? `${a.preview.headline}?` : `Run ${a.preview?.title ?? a.tool} now?`, description: `${a.credential.label} asked for this. It runs with the agent's permissions, and you need the same permission yourself.`, confirmLabel: 'Approve and run' }))) return
    setBusy(a.id + verdict)
    try {
      const r = await agentApi(p.papi).decide(a.id, verdict)
      if (r.error) toast.error(`${a.preview?.title ?? a.tool} failed`, { description: r.error.message })
      else toast.success(verdict === 'approve' ? `${a.preview?.title ?? a.tool} ran` : 'Request rejected')
      qc.invalidateQueries({ queryKey: ['agent-approvals', p.pid] })
      qc.invalidateQueries({ queryKey: ['tasks', p.pid] })
      qc.invalidateQueries({ queryKey: ['docs', p.pid] })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const view = useTaskTabView() // TES-796: the tab's list header
  const shown = (q.data?.approvals ?? []).filter((a) => matchesSearch(view.q, a.tool, a.credential.label, a.preview?.headline, a.preview?.title, a.summary))
  return (
    <ApprovalQueue intro="Agents whose policy says “Ask” queue these calls instead of running them." filter={filter} waiting="pending" onFilter={setFilter}
      error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={shown.length}
      header={{ id: 'tasks-requests', view, noun: 'request', total: q.data?.approvals.length ?? 0, onRefresh: () => { void q.refetch() }, fetching: q.isFetching, placeholder: 'Search tool, agent, what it does…' }}
      empty={{ icon: Hand, waiting: 'No requests waiting', all: 'No requests yet', text: 'When an agent calls a tool its policy marks as “Ask” (for example inviting members or publishing), the call waits here until a person approves or rejects it.' }}>
      {shown.map((a) => <li key={a.id}><HeldCallCard a={a} busy={busy} onDecide={(v) => decide(a, v)} to={p.to} dataset={p.ds} /></li>)}
    </ApprovalQueue>
  )
}

/**
 * One held call: what it would do, who asked, when it expires, Approve and Reject while it waits. Shared by a project's
 * Tasks › Requests and (TES-694) the approvals outside projects (Server admin, an organization); `to` links the
 * preview's subject into the project (left out outside projects). `onDecide` absent: no buttons.
 */
export function HeldCallCard({ a, busy, onDecide, to, dataset, where }: { a: ApprovalRequest; busy: string | null; onDecide?: (verdict: 'approve' | 'reject') => void; to?: To; /** The dataset the Studio shows (document links) */ dataset?: string; /** TES-694: the organization it waits in */ where?: string }) {
  return (
    <ApprovalCard icon={Bot} data-testid="approval-request" data-tool={a.tool} data-status={a.status}
      header={<><span className="min-w-0 text-sm font-medium" data-testid="approval-headline">{callHeadline(a.preview, a.tool)}</span><ApprovalBadge status={a.status} cancelled="Withdrawn" />{a.preview && <EffectBadges preview={a.preview} />}</>}
      actions={onDecide && a.status === 'pending' && !a.hidden && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onDecide('reject')}>{busy === a.id + 'reject' ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>
          <Button size="sm" disabled={!!busy} onClick={() => onDecide('approve')}>{busy === a.id + 'approve' ? <Loader2 className="animate-spin" /> : <Check />}Approve</Button>
        </div>
      )}>
      <p className="text-xs break-words text-muted-foreground">
        {a.preview ? <span title={a.tool}>{a.preview.title}</span> : <code className="font-mono">{a.tool}</code>} · {a.credential.label}{where ? <> · {where}</> : null} · <TimeAgo date={a.createdAt} />
        {a.status === 'pending' && <> · <Clock className="inline size-3" /> expires <TimeAgo date={a.expiresAt} /></>}
      </p>
      {a.preview ? <CallPreview preview={a.preview} to={to} dataset={dataset} /> : !a.hidden && a.summary && <p className="text-sm text-muted-foreground">{a.summary}</p>}
      {a.hidden ? <p className="text-xs text-muted-foreground">{HIDDEN_ARGS}</p> : <CallArgs label={a.result != null ? 'The whole call and its result' : 'The whole call'} values={[a.args, a.result]} />}
    </ApprovalCard>
  )
}
