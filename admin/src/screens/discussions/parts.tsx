// TES-585: small pieces the discussion screens share: the category badge, the state icons (pinned, locked, answered),
// the stacked avatars of people, and the provider that points the shared comment components at a discussion's posts.
import { useMemo, type ReactNode } from 'react'
import { CheckCircle2, Lock, Pin } from 'lucide-react'
import { CommentApiCtx } from '@/lib/comments'
import { CATEGORY_CLASS, discussionCommentApi, type DiscussionSummary, type Who } from '@/lib/discussions'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Avatar } from '@/fields/UserInput'
import { cn } from '@/lib/utils'

/** The comment components below talk to this project's discussion routes (people, uploads, edits, the Trash, reactions). */
export function DiscussionApi({ pid, ds, children }: { pid: string; ds: string; children: ReactNode }) {
  const value = useMemo(() => discussionCommentApi(pid, ds), [pid, ds])
  return <CommentApiCtx.Provider value={value}>{children}</CommentApiCtx.Provider>
}

export function CategoryBadge({ category, className }: { category: DiscussionSummary['category']; className?: string }) {
  if (!category) return null
  return <Badge variant="outline" className={cn('h-5 max-w-40 truncate px-1.5 text-[11px] font-medium', CATEGORY_CLASS[category.color], className)} data-testid="discussion-category">{category.name}</Badge>
}

/** Pinned, locked and answered, as icons with a label for screen readers and a tooltip. */
export function StateIcons({ d }: { d: Pick<DiscussionSummary, 'pinned' | 'locked' | 'answered'> }) {
  const icon = (show: boolean, label: string, Icon: typeof Pin, cls: string, testId: string) => show && (
    <Tooltip>
      <TooltipTrigger asChild><span className={cn('inline-flex shrink-0', cls)} data-testid={testId}><Icon className="size-3.5" aria-hidden /><span className="sr-only">{label}</span></span></TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
  return (
    <>
      {icon(!!d.pinned, 'Pinned', Pin, 'text-primary', 'discussion-pinned')}
      {icon(!!d.locked, 'Locked', Lock, 'text-muted-foreground', 'discussion-locked')}
      {icon(!!d.answered, 'Answered', CheckCircle2, 'text-emerald-600 dark:text-emerald-400', 'discussion-answered')}
    </>
  )
}

/** Overlapping avatars (at most `max`), "+N" for the rest; the names in a tooltip. */
export function People({ people, total, max = 4, className, label }: { people: Who[]; total?: number; max?: number; className?: string; label: string }) {
  const shown = people.slice(0, max)
  const more = Math.max(0, (total ?? people.length) - shown.length)
  if (!shown.length) return null
  const names = people.map((x) => x.name).join(', ')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('flex shrink-0 items-center -space-x-1.5', className)} tabIndex={0} aria-label={`${label}: ${names}${more ? ` and ${more} more` : ''}`}>
          {shown.map((x) => <Avatar key={x.id} id={x.id} name={x.name} className="ring-2 ring-background" />)}
          {more > 0 && <span className="z-10 flex size-6 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground ring-2 ring-background" aria-hidden>+{more}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent>{names}{more ? ` and ${more} more` : ''}</TooltipContent>
    </Tooltip>
  )
}
