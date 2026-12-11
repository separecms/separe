// WS-O (TES-204): tool calls agents asked to run that need a person's decision ("require approval" in their policy).
// Approving runs the call as the agent (re-checked now); the approver must be allowed to do the same thing.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Bot, Check, Clock, Hand, Loader2, X } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { agentApi, agentKeys, type ApprovalRequest, type CallPreview } from '@/lib/agent'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ApprovalBadge, ApprovalCard, ApprovalQueue, CallArgs, HIDDEN_ARGS } from './ApprovalQueue'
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
      if (r.error) toast.error(`${a.tool} failed`, { description: r.error.message })
      else toast.success(verdict === 'approve' ? `${a.tool} ran` : 'Request rejected')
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
      {shown.map((a) => <li key={a.id}><HeldCallCard a={a} busy={busy} onDecide={(v) => decide(a, v)} to={p.to} /></li>)}
    </ApprovalQueue>
  )
}

/**
 * One held call: what it would do, who asked, when it expires, Approve and Reject while it waits. Shared by a project's
 * Tasks › Requests and (TES-694) the approvals outside projects (Server admin, an organization); `to` links the
 * preview's subject into the project (left out outside projects). `onDecide` absent: no buttons.
 */
export function HeldCallCard({ a, busy, onDecide, to, where }: { a: ApprovalRequest; busy: string | null; onDecide?: (verdict: 'approve' | 'reject') => void; to?: (...segments: string[]) => string; /** TES-694: the organization it waits in */ where?: string }) {
  return (
    <ApprovalCard icon={Bot} data-testid="approval-request" data-tool={a.tool} data-status={a.status}
      header={<><span className="min-w-0 text-sm font-medium" data-testid="approval-headline">{a.preview?.headline ?? a.preview?.title ?? a.tool}</span><ApprovalBadge status={a.status} cancelled="Withdrawn" />{a.preview && <EffectBadges preview={a.preview} />}</>}
      actions={onDecide && a.status === 'pending' && !a.hidden && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onDecide('reject')}>{busy === a.id + 'reject' ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>
          <Button size="sm" disabled={!!busy} onClick={() => onDecide('approve')}>{busy === a.id + 'approve' ? <Loader2 className="animate-spin" /> : <Check />}Approve</Button>
        </div>
      )}>
      <p className="text-xs break-words text-muted-foreground">
        <code className="font-mono">{a.tool}</code> · {a.credential.label}{where ? <> · {where}</> : null} · <TimeAgo date={a.createdAt} />
        {a.status === 'pending' && <> · <Clock className="inline size-3" /> expires <TimeAgo date={a.expiresAt} /></>}
      </p>
      {a.preview ? <Preview preview={a.preview} to={to} /> : !a.hidden && a.summary && <p className="text-sm text-muted-foreground">{a.summary}</p>}
      {a.hidden ? <p className="text-xs text-muted-foreground">{HIDDEN_ARGS}</p> : <CallArgs label={a.result != null ? 'Raw arguments and result' : 'Raw arguments'} values={[a.args, a.result]} />}
    </ApprovalCard>
  )
}

const EFFECT: Record<CallPreview['effect'], { label: string; tone: Tone }> = {
  read: { label: 'Reads only', tone: 'plain' },
  change: { label: 'Changes data', tone: 'info' },
  destructive: { label: 'Hard to undo', tone: 'bad' },
}
/** How strong the call is (from the tool's own hints), so a risky request stands out in the list. */
function EffectBadges({ preview }: { preview: CallPreview }) {
  const e = EFFECT[preview.effect]
  return (
    <>
      <ToneBadge tone={e.tone} className="h-5 text-[11px] font-normal">{e.label}</ToneBadge>
      {preview.external && <ToneBadge tone="warn" className="h-5 text-[11px] font-normal">Reaches outside Separe</ToneBadge>}
    </>
  )
}

/** TES-699: what the held call would do: the tool in a sentence, what happens after approval, and its arguments. */
function Preview({ preview, to }: { preview: CallPreview; to?: (...segments: string[]) => string }) {
  return (
    <div className="space-y-2 pt-1" data-testid="approval-preview">
      <p className="text-sm text-muted-foreground">{preview.about}</p>
      {!!preview.points?.length && (
        <div>
          <p className="text-xs font-medium">What happens when you approve</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm" data-testid="approval-points">
            {preview.points.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </div>
      )}
      {!!preview.facts.length && (
        <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm" data-testid="approval-facts">
          {preview.facts.map((f) => (
            <div key={f.name} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="min-w-0 break-words">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {preview.subject?.to && to && (
        <Link to={to(...preview.subject.to)} className="inline-flex items-center gap-1 rounded-sm text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="approval-subject">
          Open {preview.subject.label}<ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  )
}
