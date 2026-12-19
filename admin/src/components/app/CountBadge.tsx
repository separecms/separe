// The number on the corner of an icon button (unread replies, notifications, comment threads): one shape everywhere.
import { cn } from '@/lib/utils'

/**
 * A count on the top right corner of the button it belongs to; the button carries the count in its own label, so the
 * badge is hidden from assistive technology. Above `max` it shows "max+". Nothing at zero. The parent is `relative`.
 * Keyed by the count, so an animation class (the assistant's pulse) runs again when it changes.
 */
export function CountBadge({ count, max = 99, className, testId }: { count: number; max?: number; className?: string; testId?: string }) {
  if (count <= 0) return null
  return (
    <span key={count} data-count-badge aria-hidden data-testid={testId}
      className={cn('pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums ring-2 ring-background', className)}>
      {count > max ? `${max}+` : count}
    </span>
  )
}
