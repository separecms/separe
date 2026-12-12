// TES-551 (M2): Tasks › AI agents, what custom agents' background runs wait for (the agents module):
//   ai_call      a tool call held by the agent's autonomy ("Ask a person first") or the fixed floor: approve = the run
//                runs exactly these arguments as its next step (once), reject = it does not; both with an optional comment
//   ai_proposal  a change an agent with autonomy Suggest proposed: approve = apply it to the draft, reject = discard it
// Each links to its run (Settings › AI › Calls › <run>).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, ChevronDown, Clock, FileDiff, FilePlus2, Hand, ListTree, Loader2, Shapes, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { tasksApi, taskKeys, type Task } from '@/lib/tasks'
import { docPath } from '@/lib/links'
import { HOLD_REASON } from '@/lib/ai-agents'
import type { Change, SchemaCard } from '@/lib/assistant'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { FieldDiff } from '@/components/app/FieldDiff'
import { SchemaChangeBody } from '@/components/assistant/SchemaProposalCard'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ApprovalBadge, ApprovalCard, ApprovalQueue, CallArgs, HIDDEN_ARGS } from '@/components/agent/ApprovalQueue'
import { matchesSearch, useTaskTabView } from './TaskTabHeader'

interface CallDetails {
  approvalId: string; runId: string; agent: { id: string; slug: string; name: string } | null; tool: string; reason: string; dataset: string
  args: Record<string, unknown> | null; expiresAt: string; decidedBy: string | null; comment: string | null; runStatus: string | null; hidden?: boolean
}
interface ProposalDetails {
  proposalId: string; runId: string | null; expiresAt: string | null
  view: { type?: string; title?: string; summary?: string; created?: boolean; changes?: Change[]; kind?: 'schema'; schema?: SchemaCard }
}

type Pending = { task: Task; decision: 'approve' | 'reject' }

export function AgentRunTasks() {
  const p = useProject()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const q = useQuery({ queryKey: [...taskKeys.all(p.pid), 'ai-agents', filter], queryFn: () => tasksApi(p.pid).list({ kind: ['ai_call', 'ai_proposal'], status: filter, limit: 500 }), refetchInterval: 15_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const decide = async (t: Task, decision: 'approve' | 'reject', comment?: string) => {
    setBusy(t.id + decision)
    try {
      // TES-456: a schema change that leaves documents invalid is applied anyway once the person approves it here.
      const schema = (t.details as unknown as ProposalDetails).view?.kind === 'schema' ? (t.details as unknown as ProposalDetails).view.schema : undefined
      await tasksApi(p.pid).decide(t.id, decision, { ...(comment?.trim() ? { comment: comment.trim() } : {}), ...(schema?.forceRequired && decision === 'approve' ? { input: { force: true } } : {}) })
      toast.success(t.kind === 'ai_call'
        ? (decision === 'approve' ? 'Approved: the run goes on' : 'Rejected: the run goes on without it')
        : (decision === 'approve' ? (schema ? 'Schema updated' : 'Applied to the draft') : 'Proposal discarded'))
      if (schema && decision === 'approve') void qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      setPending(null)
      void qc.invalidateQueries({ queryKey: taskKeys.all(p.pid) })
      void qc.invalidateQueries({ queryKey: ['ai-runs', p.pid] })
      void qc.invalidateQueries({ queryKey: ['docs', p.pid] })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const view = useTaskTabView() // TES-796: the tab's list header
  const shown = (q.data?.tasks ?? []).filter((t) => matchesSearch(view.q, t.title, t.summary, t.requestedBy?.label, (t.details as { tool?: string }).tool))
  return (
    <>
      <ApprovalQueue testId="agent-run-tasks" intro="Calls custom agents may not make on their own, and changes they propose. The run waits until you decide." filter={filter} waiting="open" onFilter={setFilter}
        error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={shown.length}
        header={{ id: 'tasks-agents', view, noun: 'task', total: q.data?.tasks.length ?? 0, onRefresh: () => { void q.refetch() }, fetching: q.isFetching, placeholder: 'Search agent, tool, change…' }}
        empty={{ icon: Bot, waiting: 'Nothing waits for you', all: 'Nothing yet', testId: 'agent-run-tasks-empty', text: 'When a custom agent wants to publish, delete or change settings, or proposes a change, it waits here until a person decides.' }}>
        {shown.map((t) => (
          <li key={t.id}>{t.kind === 'ai_call'
            ? <CallItem t={t} busy={busy} onDecide={(decision) => setPending({ task: t, decision })} />
            : <ProposalItem t={t} busy={busy} onDecide={(decision) => void decide(t, decision)} />}</li>
        ))}
      </ApprovalQueue>
      <DecideDialog pending={pending} busy={!!busy} onClose={() => setPending(null)} onDecide={(comment) => pending && void decide(pending.task, pending.decision, comment)} />
    </>
  )
}

function RunLink({ runId }: { runId: string | null }) {
  const p = useProject()
  if (!runId || !p.moduleOn('ai')) return null
  return <Link to={p.to('settings', 'ai', 'calls', runId)} className="inline-flex items-center gap-1 underline-offset-4 hover:text-foreground hover:underline" data-testid="task-run-link"><ListTree className="size-3" aria-hidden />Its run</Link>
}

function CallItem({ t, busy, onDecide }: { t: Task; busy: string | null; onDecide: (d: 'approve' | 'reject') => void }) {
  const d = t.details as unknown as CallDetails
  return (
    <ApprovalCard icon={Hand} data-testid="ai-call-task" data-id={t.id} data-status={t.status} data-tool={d.tool} aria-label={t.title}
      header={<><span className="text-sm font-medium">{d.agent?.name ?? 'An agent'}</span><code className="font-mono text-sm">{d.tool}</code><ApprovalBadge status={t.status} /></>}
      actions={<>
        {t.status === 'open' && t.canDecide && (
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onDecide('reject')} data-testid="ai-call-reject"><X />Reject</Button>
            <Button size="sm" disabled={!!busy} onClick={() => onDecide('approve')} data-testid="ai-call-approve"><Check />Approve</Button>
          </div>
        )}
        {t.status === 'open' && !t.canDecide && <p className="shrink-0 text-xs text-muted-foreground sm:max-w-40 sm:text-right">You cannot decide it: it needs the permission the call uses.</p>}
      </>}>
      <p className="text-xs text-foreground/80" data-testid="ai-call-reason">{HOLD_REASON[d.reason] ?? d.reason}.</p>
      {t.summary && <p className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.summary}</p>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span className="font-mono">{d.dataset}</span>
        <TimeAgo date={t.createdAt} />
        {t.status === 'open' && <span className="inline-flex items-center gap-1"><Clock className="size-3" aria-hidden />expires <TimeAgo date={d.expiresAt} /></span>}
        <RunLink runId={d.runId} />
      </p>
      {t.status !== 'open' && d.comment && <p className="text-xs text-muted-foreground">Comment: “{d.comment}”</p>}
      {d.hidden || !d.args ? <p className="text-xs text-muted-foreground">{HIDDEN_ARGS}</p> : <CallArgs label="Arguments" values={[d.args]} testId="ai-call-args" toggleTestId="ai-call-args-toggle" />}
    </ApprovalCard>
  )
}

function ProposalItem({ t, busy, onDecide }: { t: Task; busy: string | null; onDecide: (d: 'approve' | 'reject') => void }) {
  const p = useProject()
  const d = t.details as unknown as ProposalDetails
  const v = d.view ?? {}
  const changes = v.changes ?? []
  const Icon = v.kind === 'schema' ? Shapes : v.created ? FilePlus2 : FileDiff
  return (
    <ApprovalCard icon={Icon} data-testid="ai-proposal-task" data-id={t.id} data-status={t.status} aria-label={t.title}
      header={<>
        {t.document?.type && !v.created && v.kind !== 'schema' ? <Link to={docPath(p.to, t.document.type, t.document.id)} className="min-w-0 truncate text-sm font-medium hover:underline">{t.title}</Link> : <span className="min-w-0 truncate text-sm font-medium">{t.title}</span>}
        {v.type && <Badge variant="secondary" className="h-5 text-[11px] font-normal">{v.kind === 'schema' ? 'Schema change' : v.created ? `New ${v.type}` : v.type}</Badge>}
        <ApprovalBadge status={t.status} />
      </>}
      actions={<>
      {t.status === 'open' && t.canDecide && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onDecide('reject')} data-testid="ai-proposal-reject">{busy === t.id + 'reject' ? <Loader2 className="animate-spin" /> : <X />}Discard</Button>
          <Button size="sm" disabled={!!busy} onClick={() => onDecide('approve')} data-testid="ai-proposal-apply">{busy === t.id + 'approve' ? <Loader2 className="animate-spin" /> : <Check />}{v.kind === 'schema' ? (v.schema?.forceRequired ? 'Apply anyway' : 'Apply') : 'Apply to draft'}</Button>
        </div>
      )}
      </>}>
      {t.summary && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.summary}</p>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span>Proposed by {t.requestedBy?.label ?? 'an agent'}</span>
        <TimeAgo date={t.createdAt} />
        {t.status === 'open' && d.expiresAt && <span className="inline-flex items-center gap-1"><Clock className="size-3" aria-hidden />expires <TimeAgo date={d.expiresAt} /></span>}
        <RunLink runId={d.runId} />
      </p>
      {v.kind === 'schema' && v.schema ? <div className="pt-1"><SchemaChangeBody card={v.schema} /></div> : changes.length > 0 && (
        <Collapsible defaultOpen={t.status === 'open' && changes.length <= 3}>
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronDown className="size-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden />{changes.length} change{changes.length === 1 ? '' : 's'}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <dl className="mt-2 space-y-3" data-testid="ai-proposal-changes">
              {changes.map((c) => (
                <div key={c.path} className="space-y-1">
                  <dt className="text-xs font-medium">{c.label || c.path}{c.label && c.label !== c.path && <span className="ml-1.5 font-mono text-[10px] font-normal text-muted-foreground">{c.path}</span>}</dt>
                  <dd><FieldDiff before={c.before} after={c.after} /></dd>
                </div>
              ))}
            </dl>
          </CollapsibleContent>
        </Collapsible>
      )}
    </ApprovalCard>
  )
}

/** Approve or reject a held call, with an optional comment the run and the activity log keep. */
function DecideDialog({ pending, busy, onClose, onDecide }: { pending: Pending | null; busy: boolean; onClose: () => void; onDecide: (comment: string) => void }) {
  const [comment, setComment] = useState('')
  const d = pending?.task.details as unknown as CallDetails | undefined
  const approve = pending?.decision === 'approve'
  return (
    <Dialog open={!!pending} onOpenChange={(o) => { if (!o && !busy) { onClose(); setComment('') } }}>
      <DialogContent className="sm:max-w-md" data-testid="ai-call-decide-dialog">
        <DialogHeader>
          <DialogTitle>{approve ? `Approve ${d?.tool}?` : `Reject ${d?.tool}?`}</DialogTitle>
          <DialogDescription>
            {approve ? `${d?.agent?.name ?? 'The agent'} runs exactly these arguments once, as its next step, with its own credential. You need the same permission yourself.`
              : `${d?.agent?.name ?? 'The agent'} is told the call was rejected and goes on without it.`}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-call-comment">Comment <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id="ai-call-comment" rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={approve ? 'Why it is fine' : 'Why not, so the agent can do better'} data-testid="ai-call-comment" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { onClose(); setComment('') }} disabled={busy}>Cancel</Button>
          <Button variant={approve ? 'default' : 'destructive'} onClick={() => { onDecide(comment); setComment('') }} disabled={busy} data-testid="ai-call-decide-confirm">
            {busy ? <Loader2 className="animate-spin" /> : approve ? <Check /> : <X />}{approve ? 'Approve' : 'Reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
