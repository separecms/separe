// TES-584: Reviews before publishing, a view of All tasks (kind publish_review): what people want to publish where an
// approval rule asks for a review. Each request shows the note and every field that changes against the published version.
// Approve lets it be published as it is; Approve and publish does both; Reject takes a comment for the person who asked.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, CircleOff, FilePen, FilePlus2, Layers2, Loader2, Send, Trash2, UserCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { MAX_REVIEW_TEXT, type Takedown } from '@/lib/reviews'
import { tasksApi, taskKeys, type Decision, type Task } from '@/lib/tasks'
import { refreshInbox } from '@/lib/inbox'
import { docPath } from '@/lib/links'
import { fieldAt } from '@/lib/schema'
import { toastError } from '@/lib/toast'
import type { Change } from '@/lib/assistant'
import { FieldChangeList, type DiffRefs } from '@/components/app/FieldDiff'
import { Notice } from '@/components/app/Notice'
import { PeekButton, peekAttrs } from '@/components/app/PeekHost'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ApprovalBadge, ApprovalCard, ApprovalProgress, ApprovalQueue } from '@/components/agent/ApprovalQueue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { matchesSearch, useTaskTabView } from './TaskTabHeader'

interface ReviewDetails {
  /** The published document would be taken down (TES-973); left out: published. */ action?: Takedown
  state: string; /** the caller asked */ mine: boolean; /** the caller changed the draft */ author: boolean; dataset: string; typeTitle: string; created: boolean; note: string | null; rev: string | null
  releaseId: string | null; releaseTitle?: string
  changes: Change[]; hiddenFields: number; refs?: DiffRefs; errors: number; problems: { path: string; label: string; message: string }[]
  authors: { id: string; name: string }[]; comment?: string | null; decidedBy?: string | null; decidedAt?: string | null
}
const det = (t: Task) => t.details as unknown as ReviewDetails
type Verdict = Extract<Decision, 'approve' | 'publish' | 'reject'>

export function PublishReviews() {
  const p = useProject()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [ask, setAsk] = useState<{ task: Task; decision: Verdict } | null>(null)
  const [busy, setBusy] = useState(false)
  const q = useQuery({ queryKey: [...taskKeys.all(p.pid), 'publish_review', filter], queryFn: () => tasksApi(p.pid).list({ kind: ['publish_review'], status: filter, limit: 500 }), refetchInterval: 15_000 })
  const view = useTaskTabView()
  const shown = (q.data?.tasks ?? []).filter((t) => matchesSearch(view.q, t.title, t.summary, t.requestedBy?.label, det(t).typeTitle, det(t).releaseTitle))
  const decide = async (t: Task, decision: Decision, comment?: string) => {
    setBusy(true)
    try {
      const r = await tasksApi(p.pid).decide(t.id, decision, { ...(comment ? { comment } : {}), ...(det(t).rev ? { rev: det(t).rev! } : {}) })
      toast.success(r.status === 'open' ? 'Your approval is recorded' : { approve: `Approved “${t.title}”`, publish: `${{ publish: 'Published', unpublish: 'Unpublished', delete: 'Deleted' }[det(t).action ?? 'publish']} “${t.title}”`, reject: `“${t.title}” is not approved`, cancel: 'The request is withdrawn' }[decision], { description: r.outcome })
      setAsk(null)
    } catch (e) { toastError(e) } finally {
      setBusy(false)
      refreshInbox(qc, p.pid)
      void qc.invalidateQueries({ queryKey: ['docs', p.pid] })
    }
  }
  return (
    <>
      <ApprovalQueue testId="publish-reviews" filter={filter} waiting="open" onFilter={setFilter}
        intro="What waits for a review before it is published, unpublished or deleted. An approval is for exactly this version, and nobody approves their own change."
        error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={shown.length}
        header={{ id: 'tasks-publishing', view, noun: 'review', total: q.data?.tasks.length ?? 0, onRefresh: () => { void q.refetch() }, fetching: q.isFetching, placeholder: 'Search document, type, who asked…' }}
        empty={{ icon: UserCheck, waiting: 'No reviews wait', all: 'No reviews yet', testId: 'publish-reviews-empty', text: 'What somebody asks to have published, unpublished or deleted after a review waits here.' }}>
        {shown.map((t) => <li key={t.id} {...(t.document ? peekAttrs({ id: t.document.id, type: t.document.type, title: t.title }) : {})}><Review t={t} busy={busy} onAsk={(decision) => setAsk({ task: t, decision })} onWithdraw={() => void decide(t, 'cancel')} /></li>)}
      </ApprovalQueue>
      {ask && <DecideDialog key={ask.task.id + ask.decision} {...ask} busy={busy} onClose={() => setAsk(null)} onDecide={(c) => void decide(ask.task, ask.decision, c)} />}
    </>
  )
}

function Review({ t, busy, onAsk, onWithdraw }: { t: Task; busy: boolean; onAsk: (d: Verdict) => void; onWithdraw: () => void }) {
  const p = useProject()
  const d = det(t)
  const open = t.status === 'open'
  const mayApprove = t.canDecide && (!t.approval || t.approval.mayApprove)
  return (
    <ApprovalCard icon={d.action === 'delete' ? Trash2 : d.action ? CircleOff : d.created ? FilePlus2 : FilePen} data-testid="publish-review" data-action={d.action ?? 'publish'} data-id={t.document?.id} data-status={t.status} aria-label={t.title}
      header={<>
        {t.document ? <Link to={docPath(p.to, t.document.type, t.document.id)} className="min-w-0 truncate text-sm font-medium hover:underline">{t.title}</Link> : <span className="min-w-0 truncate text-sm font-medium">{t.title}</span>}
        <Badge variant="secondary" className="h-5 text-[11px] font-normal">{d.created && !d.action ? `New ${d.typeTitle}` : d.typeTitle}</Badge>
        {d.action && <Badge variant="outline" className="h-5 text-[11px] font-normal">{d.action === 'delete' ? 'Delete' : 'Unpublish'}</Badge>}
        {d.releaseId && <Link to={p.to('releases', d.releaseId)} className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"><Layers2 className="size-3 shrink-0" aria-hidden /><span className="truncate">{d.releaseTitle ?? 'In a release'}</span></Link>}
        {!open && <ApprovalBadge status={t.status} />}
      </>}
      actions={open && <div className="flex shrink-0 flex-col items-end gap-2">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {t.approval && (t.approval.need > 1 || !mayApprove) && <ApprovalProgress a={t.approval} />}
          {t.canDecide ? <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onAsk('reject')} data-testid="publish-review-reject"><X />Reject</Button>
            <Button size="sm" variant={t.publish?.canDecide ? 'outline' : 'default'} disabled={busy || !mayApprove} onClick={() => onAsk('approve')} data-testid="publish-review-approve"><Check />Approve</Button>
            {t.publish?.canDecide && <Button size="sm" disabled={busy || !mayApprove} onClick={() => onAsk('publish')} data-testid="publish-review-publish">{d.action === 'delete' ? <Trash2 /> : d.action ? <CircleOff /> : <Send />}Approve and {d.action ?? 'publish'}</Button>}
          </> : <p className="text-xs text-muted-foreground sm:max-w-52 sm:text-right" data-testid="publish-review-why">{d.author ? d.action ? 'You asked for it, so somebody else approves it.' : 'You changed it, so somebody else approves it.' : 'You cannot decide it: it needs permission to publish this content.'}</p>}
        </div>
        <div className="flex items-center gap-1">
          {d.mine && <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={onWithdraw} data-testid="publish-review-withdraw">Withdraw</Button>}
          {t.document && <PeekButton target={{ id: t.document.id, type: t.document.type, title: t.title }} />}
        </div>
      </div>}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span>Requested by {d.mine ? 'you' : t.requestedBy?.label ?? 'somebody'}</span>
        <TimeAgo date={t.createdAt} />
        {d.authors.length > 0 && !d.action && <span>Changed by {d.authors.map((a) => a.name).join(', ')}</span>}
        {d.hiddenFields > 0 && <span>{d.hiddenFields} private {d.hiddenFields === 1 ? 'field' : 'fields'} not shown</span>}
      </p>
      {d.note && <p className="text-sm [overflow-wrap:anywhere]" data-testid="publish-review-note">“{d.note}”</p>}
      {!open && (d.decidedBy || d.comment) && <p className="text-xs text-muted-foreground" data-testid="publish-review-decision">{d.decidedBy ? `Decided by ${d.decidedBy}` : ''}{d.comment ? `${d.decidedBy ? ': ' : ''}“${d.comment}”` : ''}</p>}
      {open && d.errors > 0 && <Notice tone="bad" size="sm" icon={CircleAlert} title={`${d.errors} validation ${d.errors === 1 ? 'error' : 'errors'}: it cannot be published yet`}><ul>{d.problems.map((x) => <li key={x.path + x.message}><span className="font-medium">{x.label}</span>: {x.message}</li>)}</ul></Notice>}
      {d.changes.length > 0 && (
        <div className="pt-1" data-testid="publish-review-changes">
          <FieldChangeList idPrefix={`publish-${t.id}`} refs={d.refs} max={20} changes={d.changes.map((c) => ({ key: c.path, label: c.label || c.path, path: c.label && c.label !== c.path ? c.path : undefined, before: c.before, after: c.after, field: t.document && !c.path.includes('[') ? fieldAt(p.schema, t.document.type, c.path) : undefined }))} />
        </div>
      )}
    </ApprovalCard>
  )
}

const TEXT: Record<Verdict, { title: (t: string) => string; confirm: string; label: string; placeholder: string }> = {
  approve: { title: (t) => `Approve “${t}”?`, confirm: 'Approve', label: 'Comment', placeholder: 'Anything the author should know' },
  publish: { title: (t) => `Approve and publish “${t}”?`, confirm: 'Approve and publish', label: 'Comment', placeholder: 'Anything the author should know' },
  reject: { title: (t) => `Reject “${t}”?`, confirm: 'Reject', label: 'Why, or what to change', placeholder: 'Who asked reads this in the editor and in their Inbox' },
}
function DecideDialog({ task: t, decision, busy, onClose, onDecide }: { task: Task; decision: Verdict; busy: boolean; onClose: () => void; onDecide: (comment?: string) => void }) {
  const [comment, setComment] = useState('')
  const act = det(t).action
  const x = decision === 'publish' && act ? { ...TEXT.publish, title: (s: string) => `Approve and ${act} “${s}”?`, confirm: `Approve and ${act}` } : TEXT[decision]
  const reject = decision === 'reject'
  const more = !reject && t.approval ? t.approval.need - t.approval.by.length - 1 : 0
  const done = act === 'delete' ? 'deleted' : 'unpublished'
  const describe = act && !(more > 0) ? (reject ? 'It stays published.' : decision === 'publish' ? (act === 'delete' ? 'It is deleted now, with its draft. It can be restored from the Trash.' : 'It leaves the website and the public API now. The content stays as a draft.')
    : det(t).releaseId ? 'It may be unpublished by its release.' : `It may be ${done} as it is published now. Nothing changes yet.`)
    : reject ? 'The draft stays as it is and nothing is published.'
    : more > 0 ? `The rule asks for ${t.approval!.need} approvals. Yours is recorded; ${more} more ${more === 1 ? 'is' : 'are'} needed.`
    : decision === 'publish' ? 'It goes live now, exactly as shown here.'
    : det(t).releaseId ? 'It may go live with its release, exactly as shown here.' : 'It may be published exactly as shown here. Nothing goes live now.'
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-md" data-testid="publish-review-dialog">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{x.title(t.title)}</DialogTitle>
          <DialogDescription>{describe}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="publish-review-comment">{x.label} {!reject && <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
          <Textarea id="publish-review-comment" rows={3} maxLength={MAX_REVIEW_TEXT} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={x.placeholder} data-testid="publish-review-comment" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={reject ? 'destructive' : 'default'} disabled={busy || (reject && !comment.trim())} onClick={() => onDecide(comment.trim() || undefined)} data-testid="publish-review-confirm">{busy && <Loader2 className="animate-spin" />}{x.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
