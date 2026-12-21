// TES-559: the embargo in the Studio. EmbargoNotice sits above the editor's publish controls while the document's
// embargo time is ahead (Publish is disabled then, with the same reason); EmbargoBadge marks such documents in lists.
// Who may edit the document lifts the embargo by changing the date: there is no override.
import { CalendarClock, Hourglass } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ToneBadge } from '@/components/app/ToneBadge'
import { formatInZone } from '@/lib/releases'
import { embargoAhead } from '@/lib/embargo'

/** "Embargoed until <time>": the reason Publish is disabled (also its tooltip). */
export const embargoReason = (until: string) => `Embargoed until ${formatInZone(until)}. Publish is available then, or schedule it.`

export function EmbargoNotice({ until, field, scheduledAt, onSchedule }: {
  until: string
  /** The embargo field's title (the date to change to lift it). */
  field: string
  /** A pending publish of this document at or after the embargo. */
  scheduledAt?: string | null
  /** Opens the schedule dialog at the embargo time; left out when the type or the role cannot schedule. */
  onSchedule?: () => void
}) {
  return (
    <Notice bar="bottom" size="sm" icon={Hourglass} data-testid="embargo-notice" actions={onSchedule && !scheduledAt && (
      <Button type="button" size="sm" variant="outline" className="h-7 bg-background" onClick={onSchedule} data-testid="embargo-schedule">
        <CalendarClock />Schedule for the embargo time
      </Button>
    )}>
      <span className="font-medium">Embargoed until {formatInZone(until)}.</span>{' '}
      {scheduledAt
        ? <>Publish is scheduled for {formatInZone(scheduledAt)}.</>
        : <>Publish is available then, or schedule it. <span className="text-muted-foreground">To lift it, change “{field}”.</span></>}
    </Notice>
  )
}

/** A list row's badge while a draft's embargo is ahead (published rows without changes have nothing to hold back). */
export function EmbargoBadge({ value, status }: { value: unknown; status?: 'draft' | 'changed' | 'published' }) {
  const until = embargoAhead(value)
  if (!until || status === 'published') return null
  return (
    <Tooltip>
      {/* Inside the row's link (like the release badge): not focusable itself; the label carries the time. */}
      <TooltipTrigger asChild>
        <ToneBadge tone="warn" className="h-5 shrink-0 gap-1 px-1.5 text-[10px]" data-testid="row-embargoed" aria-label={`Embargoed until ${formatInZone(until)}`}>
          <Hourglass className="size-3" aria-hidden />Embargoed
        </ToneBadge>
      </TooltipTrigger>
      <TooltipContent>Embargoed until {formatInZone(until)}</TooltipContent>
    </Tooltip>
  )
}
