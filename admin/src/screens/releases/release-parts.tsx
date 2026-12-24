// What the list and the page of a release share: the state's badge and the word for when it goes live.
import { stateStyle, type Release } from '@/lib/releases'
import { formatDate } from '@/lib/time'
import { ToneBadge } from '@/components/app/ToneBadge'
import { cn } from '@/lib/utils'

export function StateBadge({ release }: { release: Pick<Release, 'state' | 'waiting'> }) {
  const s = stateStyle(release)
  return <ToneBadge tone={s.tone} className="gap-1.5 font-medium"><span className={cn('size-1.5 rounded-full', s.dot)} />{s.label}</ToneBadge>
}

/** The day a release goes (or went) live, as a small calendar leaf. */
export function DayLeaf({ iso, zone, className }: { iso: string; zone?: string | null; className?: string }) {
  const part = (o: Intl.DateTimeFormatOptions) => formatDate(iso, { ...o, timeZone: zone || undefined })
  return (
    <span className={cn('flex size-11 shrink-0 flex-col items-center justify-center rounded-lg border bg-muted/40 leading-none', className)} aria-hidden>
      <span className="text-[10px] font-medium text-muted-foreground uppercase">{part({ month: 'short' })}</span>
      <span className="mt-0.5 text-base font-semibold tabular-nums">{part({ day: 'numeric' })}</span>
    </span>
  )
}
