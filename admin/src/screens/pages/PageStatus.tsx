// 0.54 (TES-447): a page's publication status in the Notion-style sidebar, after its title. Published pages show
// nothing (most pages are, so the title keeps the room); a draft that was never published and a published page with
// unpublished changes show a small dot, named for screen readers and in a tooltip.
import { statusDot } from '@/components/app/common'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const LABEL: Record<string, string> = { draft: 'Draft: not published yet', changed: 'Published, with unpublished changes' }

export function PageStatus({ status, className }: { status?: string | null; className?: string }) {
  if (!status || !LABEL[status]) return null
  // TES-748: the Studio's tooltip on hover (a native title shows too late to be noticed)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={LABEL[status]} data-testid="page-status" data-status={status}
          className={cn('size-1.5 shrink-0 rounded-full', statusDot(status), className)} />
      </TooltipTrigger>
      <TooltipContent>{LABEL[status]}</TooltipContent>
    </Tooltip>
  )
}
