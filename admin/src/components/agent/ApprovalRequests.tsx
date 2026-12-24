// WS-O (TES-204): tool calls agents asked to run that need a person's decision: their connection's policy, an approval
// rule or the agent boundaries hold them. Approving runs the call as the agent (re-checked now). A project's calls are
// its Inbox's All tasks › Requests; TES-890: the calls outside projects are on the Inbox page of the Studio
// (screens/inbox/OutsideInbox), with the same card and the same decision.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, Clock, Hand, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { agentKeys, type ApprovalRequest } from '@/lib/agent'
import { tasksApi, type Task } from '@/lib/tasks'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ApprovalBadge, ApprovalCard, ApprovalProgress, ApprovalQueue, CallArgs, HIDDEN_ARGS } from './ApprovalQueue'
import { CallPreview, EffectBadges, callHeadline, type To } from './CallPreview'
import { matchesSearch, useTaskTabView } from '@/components/tasks/TaskTabHeader'

const callOf = (t: Task) => t.details as unknown as ApprovalRequest

/** Approve or reject a held call: the question, the decision, what came of it. `busy` is the task id and the verdict. */
export function useCallDecision<T extends Task>(decide: (id: string, verdict: 'approve' | 'reject') => Promise<T>, done: () => void) {
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (t: T, verdict: 'approve' | 'reject') => {
    const a = callOf(t)
    const name = a.preview?.title ?? a.tool
    const more = t.approval ? t.approval.need - t.approval.by.length - 1 : 0
    if (verdict === 'approve' && !(await confirmDialog({ title: a.preview?.headline ? `${a.preview.headline}?` : `Run ${name}?`,
      description: more > 0 ? `${a.credential.label} asked for this. Your approval is recorded; it runs when ${more} more ${more === 1 ? 'person approves' : 'people approve'} it.` : `${a.credential.label} asked for this. It runs now, with the agent's own access.`,
      confirmLabel: more > 0 ? 'Approve' : 'Approve and run' }))) return
    if (verdict === 'reject' && !(await confirmDialog({ title: `Reject ${name}?`, description: 'The agent is told that a person rejected it. Nothing runs.', confirmLabel: 'Reject', destructive: true }))) return
    setBusy(t.id + verdict)
    try {
      const after = await decide(t.id, verdict)
      const error = after.status === 'failed' ? (callOf(after).result as { error?: { message?: string } } | null)?.error : undefined
      if (error) toast.error(`${name} failed`, { description: error.message })
      else toast.success(after.outcome ?? (verdict === 'approve' ? `${name} ran` : 'Request rejected'))
    } catch (e) { toastError(e) } finally { setBusy(null); done() }
  }
  return { busy, run }
}

export function ApprovalRequests() {
  const p = useProject()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const q = useQuery({ queryKey: agentKeys.approvals(p.pid, filter), queryFn: () => tasksApi(p.pid).list({ kind: ['tool_call'], status: filter, limit: 200 }), refetchInterval: 30_000 })
  const { busy, run } = useCallDecision((id, verdict) => tasksApi(p.pid).decide(id, verdict), () => {
    for (const key of ['agent-approvals', 'tasks', 'docs', 'inbox']) void qc.invalidateQueries({ queryKey: [key, p.pid] })
  })
  const view = useTaskTabView() // TES-796: the tab's list header
  const shown = (q.data?.tasks ?? []).filter((t) => { const a = callOf(t); return matchesSearch(view.q, a.tool, a.credential.label, a.preview?.headline, a.preview?.title, a.summary) })
  return (
    <ApprovalQueue intro="Calls of agents that wait for a person: the agent's connection asks first, an approval rule holds them, or the change always needs a person." filter={filter} waiting="open" onFilter={setFilter}
      error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={shown.length}
      header={{ id: 'tasks-requests', view, noun: 'request', total: q.data?.tasks.length ?? 0, onRefresh: () => { void q.refetch() }, fetching: q.isFetching, placeholder: 'Search tool, agent, what it does…' }}
      empty={{ icon: Hand, waiting: 'No requests waiting', all: 'No requests yet', text: 'When an agent calls a tool that waits for a person (its connection asks first, or an approval rule covers it), the call waits here until someone approves or rejects it.' }}>
      {shown.map((t) => <li key={t.id}><HeldCallCard limited={p.limited} t={t} busy={busy} onDecide={(v) => void run(t, v)} to={p.to} dataset={p.ds} /></li>)}
    </ApprovalQueue>
  )
}

/**
 * One held call: what it would do, who asked, when it expires, the approvals so far, Approve and Reject while it waits.
 * `to` links the preview's subject into the project (left out outside projects); `where` names the level it waits at.
 */
/** An approved call runs with the agent's access, so a person with a limit on changes decides only those of an agent held to the same limits (`canDecide`). */
export const LIMITED_APPROVER = 'This agent may change more than your role allows you, so somebody else decides its call.'
export function HeldCallCard({ t, busy, onDecide, to, dataset, where, limited }: { /** The person has a limit on changes */ limited?: boolean; t: Task; busy: string | null; onDecide: (verdict: 'approve' | 'reject') => void; to?: To; /** The dataset the Studio shows (document links) */ dataset?: string; where?: string }) {
  const a = callOf(t)
  return (
    <ApprovalCard icon={Bot} data-testid="approval-request" data-tool={a.tool} data-status={a.status}
      header={<><span className="min-w-0 text-sm font-medium" data-testid="approval-headline">{callHeadline(a.preview, a.tool)}</span><ApprovalBadge status={a.status} cancelled="Withdrawn" />{a.preview && <EffectBadges preview={a.preview} />}</>}
      actions={t.status === 'open' && !a.hidden && (t.canDecide || t.approval) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {t.approval && <ApprovalProgress a={t.approval} />}
          {t.canDecide && <>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onDecide('reject')}>{busy === t.id + 'reject' ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>
          <Button size="sm" disabled={!!busy || (!!t.approval && !t.approval.mayApprove)} onClick={() => onDecide('approve')}>{busy === t.id + 'approve' ? <Loader2 className="animate-spin" /> : <Check />}Approve</Button>
          </>}
        </div>
      )}>
      <p className="text-xs break-words text-muted-foreground">
        {a.preview ? <span title={a.tool}>{a.preview.title}</span> : <code className="font-mono">{a.tool}</code>} · {a.credential.label}{where ? <> · {where}</> : null} · <TimeAgo date={a.createdAt} />
        {a.status === 'pending' && <> · <Clock className="inline size-3" /> expires <TimeAgo date={a.expiresAt} /></>}
      </p>
      {a.preview ? <CallPreview preview={a.preview} to={to} dataset={dataset} /> : !a.hidden && a.summary && <p className="text-sm text-muted-foreground">{a.summary}</p>}
      {limited && t.status === 'open' && !t.canDecide && <p className="text-xs text-muted-foreground" data-testid="approval-limited">{LIMITED_APPROVER}</p>}
      {a.hidden ? <p className="text-xs text-muted-foreground">{HIDDEN_ARGS}</p> : <CallArgs label={a.result != null ? 'The whole call and its result' : 'The whole call'} values={[a.args, a.result]} />}
    </ApprovalCard>
  )
}
