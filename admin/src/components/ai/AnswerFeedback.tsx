// TES-551 (M5): thumbs up / thumbs down on an AI answer: an assistant answer (its message id) or an agent run (its run
// id). Down records the rating right away and opens a small popover for an optional note; clicking the pressed thumb
// again takes the rating back (rating null). Server: POST /v1/projects/:pid/ai/feedback; the assistant panel loads the
// person's ratings of one conversation with GET …/ai/feedback?thread=<id> (useMyFeedback).
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, ThumbsDown, ThumbsUp } from 'lucide-react'
import { toast } from 'sonner'
import { feedbackApi, type Rating } from '@/lib/ai-memory'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export interface FeedbackValue { rating: Rating; comment: string | null }
const MAX_NOTE = 1_000

export const myFeedbackKey = (pid: string, threadId: string) => ['ai-feedback-mine', pid, threadId] as const

/** The person's ratings in one assistant conversation, by message id, and a setter that keeps the cache in step. */
export function useMyFeedback(pid: string, threadId: string | null) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: myFeedbackKey(pid, threadId ?? ''), queryFn: () => feedbackApi(pid).mine(threadId!), enabled: !!threadId, retry: false, staleTime: 60_000 })
  const byMessage = new Map<string, FeedbackValue>()
  for (const f of q.data?.feedback ?? []) if (f.messageId) byMessage.set(f.messageId, { rating: f.rating, comment: f.comment })
  const set = (messageId: string, v: FeedbackValue | null) => {
    if (!threadId) return
    qc.setQueryData<{ feedback: { messageId: string | null; rating: Rating; comment: string | null }[] }>(myFeedbackKey(pid, threadId), (d) => {
      const rest = (d?.feedback ?? []).filter((f) => f.messageId !== messageId)
      return { feedback: v ? [...rest, { messageId, ...v }] : rest }
    })
  }
  return { byMessage, set }
}

export function AnswerFeedback({ pid, target, value, onChange, className }: {
  pid: string
  /** The answer: an assistant message or an agent run. */
  target: { messageId: string } | { runId: string }
  value: FeedbackValue | null
  onChange?: (v: FeedbackValue | null) => void
  className?: string
}) {
  const [cur, setCur] = useState<FeedbackValue | null>(value)
  useEffect(() => { setCur(value) }, [value?.rating, value?.comment]) // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState<Rating | 'note' | null>(null)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState(value?.comment ?? '')

  const rate = async (rating: Rating | null, comment?: string): Promise<boolean> => {
    setBusy(comment !== undefined ? 'note' : rating ?? cur?.rating ?? 'up')
    try {
      const r = await feedbackApi(pid).rate(target, rating, comment)
      const next = r.feedback ? { rating: r.feedback.rating, comment: r.feedback.comment } : null
      setCur(next)
      onChange?.(next)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(null) }
  }
  const click = async (rating: Rating) => {
    if (cur?.rating === rating) { setOpen(false); await rate(null); return }
    // Down keeps the note the person wrote before; up drops it (a note explains what was wrong).
    if (await rate(rating, rating === 'down' ? (cur?.comment ?? undefined) : undefined) && rating === 'down') { setNote(cur?.comment ?? ''); setOpen(true) }
  }
  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (await rate('down', note.trim())) { setOpen(false); toast.success('Thanks for the feedback') }
  }
  const up = cur?.rating === 'up'
  const down = cur?.rating === 'down'
  return (
    <div className={cn('flex items-center gap-0.5', className)} role="group" aria-label="Rate this answer" data-testid="answer-feedback" data-rating={cur?.rating ?? 'none'}>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Helpful" aria-pressed={up} title="Helpful" disabled={!!busy} onClick={() => void click('up')}
        className={cn('text-muted-foreground', up && 'bg-accent text-emerald-700 dark:text-emerald-400')} data-testid="answer-feedback-up">
        {busy === 'up' ? <Loader2 className="animate-spin" /> : <ThumbsUp className={cn(up && 'fill-current')} />}
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Not helpful" aria-pressed={down} title="Not helpful" disabled={!!busy} onClick={() => void click('down')}
            className={cn('text-muted-foreground', down && 'bg-accent text-destructive')} data-testid="answer-feedback-down">
            {busy === 'down' ? <Loader2 className="animate-spin" /> : <ThumbsDown className={cn(down && 'fill-current')} />}
          </Button>
        </PopoverAnchor>
        <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))]" data-testid="answer-feedback-popover">
          <form onSubmit={send} className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor="answer-feedback-note" className="text-sm">What was wrong?</Label>
              <span className={cn('text-[11px] tabular-nums', note.length > MAX_NOTE ? 'text-destructive' : 'text-muted-foreground')}>{note.length} / {MAX_NOTE.toLocaleString('en')}</span>
            </div>
            <Textarea id="answer-feedback-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={MAX_NOTE} rows={3} autoFocus
              placeholder="Optional: what you expected instead" className="text-sm" data-testid="answer-feedback-note" />
            <p className="text-xs text-muted-foreground">Your rating is saved. The project's admins read the note to improve the AI.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Close</Button>
              <Button type="submit" size="sm" disabled={busy === 'note' || !note.trim()} data-testid="answer-feedback-send">{busy === 'note' && <Loader2 className="animate-spin" />}Send</Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  )
}
