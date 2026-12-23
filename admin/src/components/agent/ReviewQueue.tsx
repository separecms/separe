// Agent drafts waiting for review: the Inbox's All tasks › Agent drafts (kind draft_review of the Tasks queue). TES-931:
// each draft shows only what the agent changed, against the draft before it. Approve keeps the change in the draft and
// publishes nothing; Reject undoes the change and nothing else (its dialog says what happens, a document the agent
// created goes to the Trash); Publish is its own step with its own dialog (./PublishDraftDialog).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Bot, Check, CircleAlert, FilePen, FilePlus2, Inbox, Loader2, Send, UserRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { agentLabel, type ReviewItem } from '@/lib/agent'
import { taskKeys, tasksApi } from '@/lib/tasks'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, NoMatches, ErrorState, StatusBadge } from '@/components/app/common'
import { FieldChangeList } from '@/components/app/FieldDiff'
import { Notice } from '@/components/app/Notice'
import { fieldAt } from '@/lib/schema'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PeekButton, peekAttrs } from '@/components/app/PeekHost' // TES-788: peek at the draft
import { ApprovalCard, ApprovalProgress } from './ApprovalQueue'
import { PublishDraftDialog } from './PublishDraftDialog'
import { TaskTabHeader, matchesSearch, useTaskTabView } from '@/components/tasks/TaskTabHeader'
import { BulkDecideButtons, BulkDecideDialog, targetsOf } from '@/components/tasks/BulkDecide'

export function ReviewQueue({ q }: { q: UseQueryResult<ReviewItem[]> }) {
  const p = useProject()
  const qc = useQueryClient()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [ask, setAsk] = useState<{ item: ReviewItem; decision: 'reject' | 'publish' } | null>(null)
  const items = q.data ?? []
  const approve = async (it: ReviewItem) => {
    setBusy(it.id)
    try {
      const t = await tasksApi(p.pid).decide(it.task.id, 'approve', { rev: it.rev, reviewed: true })
      toast.success(t.status === 'open' ? 'Your approval is recorded' : `Approved “${it.title || it.id}”`, { description: t.outcome })
    } catch (e) { toastError(e) } finally {
      setBusy(null)
      for (const key of [taskKeys.all(p.pid), ['agent-reviews', p.pid], ['docs', p.pid], ['activity', p.pid]]) void qc.invalidateQueries({ queryKey: key })
    }
  }
  // TES-796: the list header of the Tasks tabs; the bulk bar's Approve and Reject confirm with a dry run (BulkDecide).
  const view = useTaskTabView()
  const shown = items.filter((it) => matchesSearch(view.q, it.title, it.typeTitle, it.type, it.id, agentLabel(it.agent, it.proposedBy)))
  const decidable = shown.filter((it) => it.task.canDecide)
  const picked = decidable.filter((it) => selected.has(it.id))
  const selectAll = () => setSelected(new Set(decidable.map((i) => i.id)))
  const header = (
    <TaskTabHeader id="tasks-drafts" view={view} noun="draft" count={q.isLoading ? undefined : shown.length} placeholder="Search title, type, agent…"
      refresh={{ onRefresh: () => { void q.refetch() }, fetching: q.isFetching }}
      intro="What AI agents changed in drafts. Approve keeps the change in the draft, Reject undoes only that change. Neither publishes: Publish is its own step."
      selection={{ count: picked.length, total: decidable.length, onSelectAll: selectAll, onClear: () => setSelected(new Set()), testId: 'review-selection',
        actions: <BulkDecideButtons tasks={targetsOf(picked.map((it) => it.task))} onDone={() => setSelected(new Set())} /> }} />
  )
  if (q.error) return <div className="space-y-3">{header}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  if (q.isLoading) return <div className="space-y-3">{header}<div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div></div>
  if (!items.length) return (
    <div className="space-y-3">
      {header}
      <EmptyState icon={Inbox} title="Nothing to review" variant="card">
        When an agent creates or edits a draft through MCP or the API, it shows up here with what it changed, for a person to approve or reject.
      </EmptyState>
    </div>
  )
  if (!shown.length) return (
    <div className="space-y-3">
      {header}
      <NoMatches query={view.q} onClear={() => view.clearAll()} />
    </div>
  )
  return (
    <div className="space-y-3">
      {header}
      {decidable.length > 1 && (
        <label className="flex w-fit items-center gap-2 text-xs text-muted-foreground" data-testid="review-head">
          <Checkbox checked={picked.length === decidable.length ? true : picked.length ? 'indeterminate' : false} onCheckedChange={(v) => (v === true ? selectAll() : setSelected(new Set()))} data-testid="select-all" />
          Select all drafts
        </label>
      )}
      <ul className="space-y-2" aria-label="Agent drafts">
        {shown.map((it) => (
          <li key={it.id} {...peekAttrs({ id: it.id, type: it.type, title: it.title })} className="flex items-start gap-2" data-testid="review-item" data-id={it.id}>
            <div className="w-4 shrink-0 pt-4">
              {it.task.canDecide && <Checkbox checked={selected.has(it.id)} onCheckedChange={(v) => setSelected((s) => { const n = new Set(s); if (v === true) n.add(it.id); else n.delete(it.id); return n })} aria-label={`Select ${it.title || it.id}`} />}
            </div>
            <div className="min-w-0 flex-1"><Draft it={it} busy={busy} onApprove={() => void approve(it)} onReject={() => setAsk({ item: it, decision: 'reject' })} onPublish={() => setAsk({ item: it, decision: 'publish' })} /></div>
          </li>
        ))}
      </ul>
      {ask?.decision === 'reject' && <BulkDecideDialog title={`Reject the change to “${ask.item.title || 'Untitled'}”?`} tasks={targetsOf([ask.item.task])} decision="reject" onClose={() => setAsk(null)} onDone={() => setSelected(new Set())} />}
      {ask?.decision === 'publish' && <PublishDraftDialog item={ask.item} onClose={() => setAsk(null)} />}
    </div>
  )
}

function Draft({ it, busy, onApprove, onReject, onPublish }: { it: ReviewItem; busy: string | null; onApprove: () => void; onReject: () => void; onPublish: () => void }) {
  const p = useProject()
  const { task } = it
  const mayApprove = !task.approval || task.approval.mayApprove
  const pub = task.publish?.approval
  const stuck = it.reject.does === 'none'
  return (
    <ApprovalCard icon={it.created ? FilePlus2 : FilePen} data-id={it.id} aria-label={it.title || it.id}
      header={<>
        <Link to={p.to('content', it.type, it.id)} className="min-w-0 truncate text-sm font-medium hover:underline">{it.title || <span className="text-muted-foreground italic">Untitled</span>}</Link>
        <StatusBadge status={it.status} compact />
        <Badge variant="secondary" className="h-5 text-[11px] font-normal">{it.created ? `New ${it.typeTitle}` : it.typeTitle}</Badge>
      </>}
      actions={<div className="flex shrink-0 flex-col items-end gap-2">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {task.approval && <ApprovalProgress a={task.approval} />}
          {task.canDecide ? <>
            <Button size="sm" variant="outline" disabled={!!busy || stuck} onClick={onReject} data-testid="review-reject"><X />Reject</Button>
            <Button size="sm" disabled={!!busy || !mayApprove} onClick={onApprove} data-testid="review-approve">{busy === it.id ? <Loader2 className="animate-spin" /> : <Check />}Approve</Button>
          </> : <p className="text-xs text-muted-foreground sm:max-w-44 sm:text-right">{it.hiddenFields ? 'It changed private fields you may not see: someone who may decides it.' : 'You cannot decide it: it needs permission to edit this content.'}</p>}
        </div>
        <div className="flex items-center gap-1">
          <PeekButton target={{ id: it.id, type: it.type, title: it.title }} />{/* TES-788 */}
          <Button variant="ghost" size="sm" className="h-7" asChild><Link to={p.to('content', it.type, it.id)}><FilePen />Open</Link></Button>
          {pub && <ApprovalProgress a={pub} publish />}
          {(task.publish?.canDecide || (it.errors > 0 && p.can('content:publish'))) && <Button variant="ghost" size="sm" className="h-7" disabled={!!busy || (!!pub && !pub.mayApprove)} onClick={onPublish} data-testid="review-publish"><Send />Publish…</Button>}
        </div>
      </div>}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1"><Bot className="size-3" aria-hidden />{agentLabel(it.agent, it.proposedBy)}</span>
        <TimeAgo date={it.updatedAt} />
        {it.edits > 1 && <span>{it.edits} edits</span>}
        {it.humanEdited && <span className="flex items-center gap-1"><UserRound className="size-3" aria-hidden />edited by a person</span>}
        {it.errors > 0 && <span className="flex items-center gap-1 text-destructive"><CircleAlert className="size-3" aria-hidden />{it.errors} error{it.errors === 1 ? '' : 's'}</span>}
      </p>
      {stuck && <Notice size="sm" className="my-1" data-testid="review-stuck" actions={<Button size="sm" variant="outline" className="h-7" asChild><Link to={p.to('content', it.type, it.id)}>Open in the editor</Link></Button>}>{it.reject.text}</Notice>}
      {it.changes.length > 0 && (
        <div className="pt-1" data-testid="review-changes">
          {!it.recorded && <p className="pb-1 text-xs text-muted-foreground">The whole draft against the published version:</p>}
          <FieldChangeList idPrefix={`draft-${it.id}`} refs={it.refs} max={100} changes={it.changes.map((c) => ({ key: c.path, label: c.label, path: c.label !== c.path ? c.path : undefined, before: c.before, after: c.after, field: c.path.includes('[') ? undefined : fieldAt(p.schema, it.type, c.path),
            badge: c.edited ? <span className="rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground">Changed again since</span> : undefined }))} />
          {!!it.review?.texts.length && (
            <dl className="mt-2.5 space-y-1 text-xs" data-testid="review-texts">
              {it.review.texts.map((t) => (
                <div key={t.path}>
                  <dt className="font-medium text-muted-foreground">Also in {t.label}</dt>
                  {t.texts.map((x, i) => <dd key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{x}</dd>)}
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
      {it.review?.counts === false && it.private && <p className="pt-1 text-xs text-muted-foreground" data-testid="review-no-count">After your approval this document still counts as text from outside for agents: {it.review.reason}.</p>}
    </ApprovalCard>
  )
}
