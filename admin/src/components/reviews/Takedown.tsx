// TES-973: unpublishing and deleting where an approval rule holds them. Every screen that takes published content down
// calls `takeDown`: it does it, or, when the server says a review is missing, asks for that review here (with a note), or
// lets a project administrator do it without one, with a reason.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, Send } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { refreshInbox } from '@/lib/inbox'
import { MAX_REVIEW_TEXT, requestReviews, takedownsOf, type DocReview, type Takedown } from '@/lib/reviews'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { create } from '@/components/app/store'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { WithoutReviewDialog, reviewersInWords } from './DocumentReview'

interface Where { pid: string; ds: string; can: (perm: string) => boolean }
interface Held {
  p: Where; title: string; docs: { id: string; action: Takedown }[]
  review: Pick<DocReview, 'approvers' | 'need'>; exception: boolean
  run: (exception?: { reason: string }) => Promise<unknown>
  resolve: (done: boolean) => void
}
const held = create<Held | null>(null)

/**
 * Take published content down. `run` does it, and passes the reason on as `reviewException` when it gets one (a request
 * that takes none says `noException`). Resolves true when it is done; false when a review was requested instead, or the person cancelled.
 */
export async function takeDown(p: Where, o: { title: string; noException?: boolean; run: Held['run'] }): Promise<boolean> {
  try { await o.run(); return true } catch (e) {
    const docs = takedownsOf(e)
    if (!docs) throw e
    const d = (e as ApiError).details as { approvers: string | null; need: number; exception: boolean }
    return new Promise((resolve) => held.set({ p, title: o.title, docs, review: d, exception: !o.noException && d.exception && p.can('admin'), run: o.run, resolve }))
  }
}

/** Ask for the review of a takedown that is known to need one (the editor), without trying it first. */
export const askTakedown = (p: Where, id: string, action: Takedown, review: DocReview, title: string, run: Held['run']): Promise<boolean> =>
  new Promise((resolve) => held.set({ p, title, docs: [{ id, action }], review, exception: review.exception, run, resolve }))

const WORD = { unpublish: { verb: 'Unpublish', done: 'unpublished' }, delete: { verb: 'Delete', done: 'deleted' } }

/** Mounted once, beside the confirmation dialogs. */
export function TakedownHost() {
  const req = held.use()
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [without, setWithout] = useState(false)
  useEffect(() => { if (req) { setNote(''); setWithout(false) } }, [req])
  const close = (done: boolean) => { req?.resolve(done); held.set(null) }
  if (!req) return null
  const w = WORD[req.docs[0].action], many = req.docs.length > 1
  const what = many ? `${req.docs.length} documents` : `“${req.title}”`
  const send = async () => {
    setBusy(true)
    try {
      const r = await requestReviews(req.p.pid, req.p.ds, req.docs.map((d) => d.id), { note, action: req.docs[0].action })
      toast.success(r.reviews.some((x) => x.created) ? 'Review requested' : 'The review was requested already', { description: `Nothing was changed. The approvers find ${many ? 'them' : 'it'} in their Inbox, in Needs you.` })
      close(false)
    } catch (e) { toastError(e) } finally {
      setBusy(false); refreshInbox(qc, req.p.pid)
      for (const d of req.docs) void qc.invalidateQueries({ queryKey: qk.info(req.p.pid, req.p.ds, d.id) })
    }
  }
  if (without) return (
    <WithoutReviewDialog open onOpenChange={(o) => { if (!o) close(false) }} title={`${w.verb} without a review?`} confirmLabel={`${w.verb} without a review`} what={many ? 'these documents' : 'this document'} doing={w.verb.toLowerCase()}
      onConfirm={async (reason) => { try { await req.run({ reason }); close(true); return false } catch (e) { toastError(e); return false } }} />
  )
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) close(false) }}>
      <DialogContent className="sm:max-w-md" data-testid="takedown-review-dialog" data-action={req.docs[0].action}>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{w.verb} {what} after a review</DialogTitle>
          <DialogDescription>{many ? 'They stay' : 'It stays'} published until then: it needs {reviewersInWords(req.review)}. Publishing a change before that asks for a new review.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="takedown-note">Note for the approvers <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id="takedown-note" rows={3} maxLength={MAX_REVIEW_TEXT} value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Why it should be ${w.done}`} data-testid="takedown-note" />
        </div>
        <DialogFooter>
          {req.exception && <Button variant="ghost" className="sm:mr-auto" disabled={busy} onClick={() => setWithout(true)} data-testid="takedown-exception">{w.verb} without a review…</Button>}
          <Button variant="outline" onClick={() => close(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy} data-testid="takedown-request">{busy ? <Loader2 className="animate-spin" /> : <Send />}Request review</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
