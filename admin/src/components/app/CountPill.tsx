// The number beside a name (a navigation row, a tab, a list, a section title): one pill in every place. The number on
// the corner of an icon button is CountBadge.
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const TONE = {
  muted: 'bg-muted text-muted-foreground',
  primary: 'bg-primary text-primary-foreground',
  ok: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  bad: 'bg-destructive text-white',
}
export type CountTone = keyof typeof TONE

/** Above `max` it shows "max+". `children` replace the number when it needs a word ("3 new"). */
export function CountPill({ count, max = 999, tone = 'muted', className, children, ...rest }: ComponentProps<'span'> & { count: number; max?: number; tone?: CountTone }) {
  return (
    <span data-count-pill {...rest}
      className={cn('inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-medium tabular-nums', TONE[tone], className)}>
      {children ?? (count > max ? `${max}+` : count)}
    </span>
  )
}
