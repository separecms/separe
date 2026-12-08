// TES-694: agent calls held outside projects (src/agent/approvals.ts). Server admin › Approvals shows the instance's
// queue (instance admins), Organization settings › Approvals one organization's (its administrators and instance
// admins). The frame and the card are the ones of a project's Tasks › Requests; approving runs the call as the agent.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Hand } from 'lucide-react'
import { toast } from 'sonner'
import { outsideApprovalKeys, outsideApprovalsApi, type ApprovalLevel, type OutsideApproval } from '@/lib/agent'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { ApprovalQueue } from './ApprovalQueue'
import { HeldCallCard } from './ApprovalRequests'

export function OutsideApprovals({ level, readOnly }: { level: ApprovalLevel; /** A suspended organization, or a viewer who may not decide: no buttons. */ readOnly?: boolean }) {
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const api = outsideApprovalsApi(level)
  const key = outsideApprovalKeys.level(level)
  const q = useQuery({ queryKey: [...key, filter], queryFn: () => api.list(filter), refetchInterval: 30_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const where = level.scope === 'instance' ? 'the server' : 'the organization'
  const decide = async (a: OutsideApproval, verdict: 'approve' | 'reject') => {
    if (verdict === 'approve' && !(await confirmDialog({ title: a.preview?.headline ? `${a.preview.headline}?` : `Run ${a.preview?.title ?? a.tool} now?`,
      description: `${a.credential.label} asked for this. It runs now with the agent's own access to ${where}.`, confirmLabel: 'Approve and run' }))) return
    if (verdict === 'reject' && !(await confirmDialog({ title: `Reject ${a.preview?.title ?? a.tool}?`, description: 'The agent is told that a person rejected it. Nothing runs.', confirmLabel: 'Reject', destructive: true }))) return
    setBusy(a.id + verdict)
    try {
      const r = await api.decide(a.id, verdict)
      const err = r.approval.status === 'failed' ? (r.approval.result as { error?: { message?: string } } | null)?.error : undefined
      if (err) toast.error(`${a.tool} failed`, { description: err.message })
      else toast.success(verdict === 'approve' ? `${a.preview?.title ?? a.tool} ran` : 'Request rejected')
    } catch (e) { toastError(e) } finally {
      setBusy(null)
      qc.invalidateQueries({ queryKey: key })
    }
  }
  const approvals = q.data?.approvals ?? []
  return (
    <ApprovalQueue testId="outside-approvals" filter={filter} waiting="open" onFilter={setFilter}
      intro="They wait here because the agent's connection asks before admin changes."
      error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={approvals.length}
      empty={{ icon: Hand, waiting: 'No calls waiting', all: 'No calls yet', testId: 'outside-approvals-empty',
        text: level.scope === 'instance'
          ? 'When an agent asks to create an organization, change users or another server setting and its connection says “Ask me before admin changes”, the call waits here. Instance admins get an email.'
          : 'When an agent asks to create a project, invite people or change the organization and its connection says “Ask me before admin changes”, the call waits here. Administrators get an email.' }}>
      {approvals.map((a) => (
        <li key={a.id}>
          <HeldCallCard a={a} busy={busy} onDecide={!readOnly && a.canDecide ? (v) => decide(a, v) : undefined} />
        </li>
      ))}
    </ApprovalQueue>
  )
}
