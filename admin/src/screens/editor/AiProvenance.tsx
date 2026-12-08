// TES-560: the editor's AI provenance badge. Shown when an AI agent wrote or changed the document (the `_ai` stamp):
// "AI · not reviewed" or "AI · reviewed". The popover says what was AI-written, by which agent and model, who reviewed
// it and how, whether the type needs a person's review before publishing, and lets a person mark it reviewed.
import { useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import type { AiProvenanceInfo, AiStamp } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { TimeAgo } from '@/components/app/TimeAgo'

const HOW: Record<NonNullable<AiStamp['review']>, string> = { edit: 'edited it', publish: 'published it', mark: 'marked it reviewed', approval: 'approved the change' }

export function AiProvenanceBadge({ id, ai, canWrite, onReviewed }: { id: string; ai: AiProvenanceInfo | undefined; canWrite: boolean; onReviewed: () => void | Promise<void> }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const cur = ai?.current ?? ai?.draft ?? ai?.published
  if (!ai || !cur) return null
  const reviewed = !!cur.reviewedAt
  const unpublishedReview = ai.published && !ai.published.reviewedAt
  const markReviewed = async () => {
    setBusy(true)
    try {
      await p.papi.actions(p.ds, [{ actionType: 'separe.action.document.review', publishedId: id }])
      toast.success('Marked as reviewed')
      setOpen(false)
      await onReviewed()
    } catch (e) { toast.error(describeError(e).title) } finally { setBusy(false) }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" data-testid="ai-provenance-badge" data-reviewed={reviewed || undefined}
          aria-label={`AI ${cur.generated === 'generated' ? 'generated' : 'assisted'}, ${reviewed ? 'reviewed by a person' : 'not reviewed by a person yet'}`}
          className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
            reviewed ? 'bg-muted text-muted-foreground hover:bg-muted/80' : 'bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300')}>
          <Sparkles className="size-3" aria-hidden />AI{!reviewed && <span className="hidden @md/editor-header:inline"> · not reviewed</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] space-y-3 text-sm" data-testid="ai-provenance-popover">
        <div>
          <p className="font-medium">{cur.generated === 'generated' ? 'Written by AI' : 'Changed by AI'}</p>
          <p className="text-xs text-muted-foreground">
            {cur.generated === 'generated' ? 'An AI agent created this document.' : 'An AI agent changed this document.'} Last AI change <TimeAgo date={cur.writtenAt} />.
          </p>
        </div>
        {ai.writers.length > 0 && (
          <ul className="space-y-1 text-xs" aria-label="AI changes">
            {ai.writers.slice(0, 3).map((w, i) => (
              <li key={i} className="flex min-w-0 justify-between gap-2">
                <span className="truncate">{w.agent}{w.model ? <span className="text-muted-foreground"> · {w.model}</span> : null}</span>
                <TimeAgo date={w.at} className="shrink-0 text-muted-foreground" />
              </li>
            ))}
          </ul>
        )}
        <div className="rounded-md border p-2 text-xs">
          {reviewed
            ? <p><span className="font-medium">Reviewed</span> {ai.reviewedBy ? <>by {ai.reviewedBy.name}</> : 'by a person'}{cur.review ? <>, who {HOW[cur.review]}</> : null}, <TimeAgo date={cur.reviewedAt!} />.</p>
            : <p><span className="font-medium">Not reviewed yet.</span> {ai.requireHumanReview
              ? 'This type is published only after a person reviews it: edit it, mark it reviewed, or publish it yourself. Agents, automations and schedules cannot publish it until then.'
              : 'A website can show a disclosure for AI-written text no person reviewed.'}</p>}
          {reviewed && unpublishedReview && <p className="mt-1 text-muted-foreground">The published version has unreviewed AI content; publishing this draft replaces it.</p>}
        </div>
        {!reviewed && canWrite && (
          <Button size="sm" className="w-full" onClick={markReviewed} disabled={busy} data-testid="ai-mark-reviewed">
            {busy && <Loader2 className="animate-spin" />}Mark as reviewed
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
