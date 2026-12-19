// TES-863: a table row's activity as one small mark after its title: the releases or schedules it is in, and its open
// comment threads (the counts the view provides, CommentCountsProvider). The title keeps its room; the tooltip and the
// screen reader name say what the mark stands for.
import { CalendarClock, Layers2, MessageSquare } from 'lucide-react'
import { useCommentCountOf } from '@/lib/comments'
import { useReleaseRowInfo } from '@/components/releases/EditorReleases'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function RowActivity({ id }: { id: string }) {
  const c = useCommentCountOf(id)
  const rel = useReleaseRowInfo(id)
  const open = c?.open ?? 0
  if (!open && !rel) return null
  const lines = [...(rel ? [`In releases: ${rel.label}`] : []), ...(open ? [`${open} open comment thread${open === 1 ? '' : 's'}`] : [])]
  const RelIcon = rel?.scheduled ? CalendarClock : Layers2
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={lines.join('. ')} className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums" data-testid="row-activity">
          {rel && <RelIcon className="size-3 text-violet-600 dark:text-violet-300" aria-hidden data-testid="release-row-badge" />}
          {open > 0 && <span className="inline-flex items-center gap-0.5" data-testid="row-comments"><MessageSquare className="size-3" aria-hidden />{open}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{lines.map((l) => <p key={l}>{l}</p>)}</TooltipContent>
    </Tooltip>
  )
}
