// TES-584: the review before publishing, where people publish: the strip above the editor's footer (who it waits for, who
// approved it, what was said), the dialog that asks for it, and the one that publishes without it, with a reason.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, MessageSquareX, RefreshCw, Send, UserCheck, UserRoundSearch } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { MAX_REVIEW_TEXT, requestReviews, type DocReview } from '@/lib/reviews'
import { refreshInbox, tasksTo } from '@/lib/inbox'
import { tasksApi } from '@/lib/tasks'
import { toastError } from '@/lib/toast'
import { Notice } from '@/components/app/Notice'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/** Who approves, in words: "an administrator or Jane", or anybody who may publish it. */
export const reviewersInWords = (r: Pick<DocReview, 'approvers' | 'need'>) =>
  `${r.need > 1 ? `${r.need} approvals` : 'an approval'} by ${r.approvers ?? (r.need > 1 ? 'people who may publish it' : 'somebody else who may publish it')}`

/** The state of the document's review above the publish controls. Nothing before somebody asked. */
export function ReviewNotice({ review: r, editing, canPublish, onChanged }: { review: DocReview; /** unsaved changes */ editing: boolean; canPublish: boolean; onChanged: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const waiting = r.required && r.state === 'open'
  // An approver decides elsewhere: look again while it waits.
  useEffect(() => {
    if (!waiting || editing) return
    const t = setInterval(() => { if (document.visibilityState === 'visible') onChanged() }, 15_000)
    return () => clearInterval(t)
  }, [waiting, editing]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!r.required || r.state === 'none') return null
  const withdraw = async () => {
    setBusy(true)
    try { await tasksApi(p.pid).decide(r.taskId!, 'cancel'); toast.success('The review request is withdrawn') } catch (e) { toastError(e) } finally { setBusy(false); refreshInbox(qc, p.pid); onChanged() }
  }
  // A rejection stays in sight while its author works on it, until the review is requested again.
  const changed = r.state === 'changed' || (editing && r.state !== 'rejected')
  const names = r.approvedBy?.join(', ')
  const common = { bar: 'bottom' as const, size: 'sm' as const, 'data-testid': 'review-notice', 'data-state': changed ? 'changed' : r.state }
  if (changed) return (
    <Notice {...common} tone="warn" icon={RefreshCw}><span className="font-medium">Changed since the {names ? `approval by ${names}` : 'review was requested'}.</span> <span className="text-muted-foreground">An approval is for exactly one version: request the review again.</span></Notice>
  )
  if (r.state === 'approved') return (
    <Notice {...common} tone="ok" icon={UserCheck}>
      {r.exceptionReason ? <><span className="font-medium">May be published without a review.</span> <span className="text-muted-foreground">Reason: “{r.exceptionReason}”</span></>
        : <><span className="font-medium">Approved{names ? ` by ${names}` : ''}.</span> <span className="text-muted-foreground">{canPublish ? 'Publish it as it is; a change asks for a new review.' : 'Somebody who may publish it can publish it now.'}</span></>}
      {r.comment && <span className="block">“{r.comment}”</span>}
    </Notice>
  )
  if (r.state === 'rejected') return (
    <Notice {...common} tone="bad" icon={MessageSquareX}><span className="font-medium">{r.decidedBy ?? 'A reviewer'} did not approve it{r.comment ? ':' : '.'}</span> {r.comment ? `“${r.comment}”` : <span className="text-muted-foreground">Change it, then request the review again.</span>}</Notice>
  )
  const mayDecide = canPublish && !r.author
  return (
    <Notice {...common} tone="info" icon={UserRoundSearch} actions={<>
      {r.requestedByMe && <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => void withdraw()} data-testid="review-withdraw">{busy && <Loader2 className="animate-spin" />}Withdraw</Button>}
      {mayDecide && <Button size="sm" variant="outline" className="h-7 bg-background" asChild><Link to={tasksTo(p.to, 'publishing')} data-testid="review-open"><UserCheck />Review</Link></Button>}
    </>}>
      <span className="font-medium">Waits for {reviewersInWords(r)}.</span>{' '}
      <span className="text-muted-foreground">{names ? `${r.approvedBy!.length} of ${r.need}: ${names}. ` : ''}Requested by {r.requestedByMe ? 'you' : r.requestedBy} {r.requestedAt && <TimeAgo date={r.requestedAt} />}.{r.author ? ' You changed it, so somebody else approves it.' : ''}</span>
    </Notice>
  )
}

/** Ask for the review of one or several documents (or of versions in a release), with a note for the approvers. */
export function RequestReviewDialog({ ids, releaseId, review, open, onOpenChange, onDone }: { ids: string[]; releaseId?: string; review?: DocReview | null; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) setNote('') }, [open])
  const many = ids.length > 1
  const send = async () => {
    setBusy(true)
    try {
      const r = await requestReviews(p.pid, p.ds, ids, { releaseId, note })
      const n = r.reviews.filter((x) => x.created).length
      toast.success(n ? (many ? `Requested ${n} review${n === 1 ? '' : 's'}` : 'Review requested') : 'The review was requested already', { description: `The approvers find ${many ? 'them' : 'it'} in their Inbox, in Needs you.` })
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false); refreshInbox(qc, p.pid); onDone() }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md" data-testid="request-review-dialog">
        <DialogHeader>
          <DialogTitle>{many ? `Request the review of ${ids.length} documents` : 'Request a review'}</DialogTitle>
          <DialogDescription>{review ? `It is published after ${reviewersInWords(review)}.` : 'They are published after an approval.'} A change after this asks for a new review.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="review-note">Note for the approvers <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id="review-note" rows={3} maxLength={MAX_REVIEW_TEXT} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed and what to look at" data-testid="review-note" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy} data-testid="review-request-send">{busy ? <Loader2 className="animate-spin" /> : <Send />}Request review</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Publish without the approval (a project administrator, where the rule allows it): the reason goes to Activity. */
export function PublishWithoutReviewDialog({ open, onOpenChange, onPublish, what = 'this document' }: { open: boolean; onOpenChange: (o: boolean) => void; what?: string; /** Resolves false when it was refused: the dialog stays with the reason. */ onPublish: (reason: string) => Promise<boolean> }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) setReason('') }, [open])
  const run = async () => { setBusy(true); try { if (await onPublish(reason.trim())) onOpenChange(false) } finally { setBusy(false) } }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md" data-testid="review-exception-dialog">
        <DialogHeader>
          <DialogTitle>Publish without a review?</DialogTitle>
          <DialogDescription>An approval rule covers {what}. As a project administrator you may publish without it. Activity keeps your name and the reason.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="review-reason">Reason</Label>
          <Textarea id="review-reason" rows={3} maxLength={MAX_REVIEW_TEXT} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why it cannot wait" data-testid="review-reason" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={() => void run()} disabled={busy || !reason.trim()} data-testid="review-exception-confirm">{busy && <Loader2 className="animate-spin" />}Publish without a review</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
