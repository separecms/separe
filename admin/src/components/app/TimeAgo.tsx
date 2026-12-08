// A moment as relative text ("5 minutes ago", "in 3 days") with the full date in its title: the one way the Studio
// writes a relative date. Text that only reads well as a sentence ("Paused 2 hours ago by Ann") can pass `prefix`.
import type { ComponentProps, ReactNode } from 'react'
import { ago, fullDate } from '@/lib/time'
import { useNow } from '@/lib/hooks'

/**
 * `<time>` with `ago(date)` and `fullDate(date)` as the title (a `title` prop replaces it, for screens that show the
 * display zone). Without a date it renders `fallback` ("Never", "–") in a span with the same class, or nothing.
 * `live` re-renders every `live` milliseconds, for labels that must keep up while the screen stays open.
 */
export function TimeAgo({ date, fallback, prefix, live, className, ...rest }: Omit<ComponentProps<'time'>, 'children' | 'dateTime'> & {
  date: string | null | undefined; fallback?: ReactNode; prefix?: ReactNode; live?: number
}) {
  useNow(live ?? 0)
  if (!date) return fallback === undefined ? null : <span className={className}>{fallback}</span>
  return <time dateTime={date} title={fullDate(date)} className={className} {...rest}>{prefix}{ago(date)}</time>
}
