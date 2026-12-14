// TES-518: the one card shell of dashboard widgets (built-in and plugin): a title row with an optional icon, hint and
// link, then the body in one of four states: loading, error (with Try again), empty, or the content. TES-725: a placed
// widget's own heading (a project admin's title) replaces the widget's, and two cards of one widget keep their own
// heading ids.
import { useId, type ReactNode } from 'react'
import { useWidgetItem } from '@/lib/dashboards'
import { Link } from 'react-router'
import { ArrowRight, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'

export const widgetLinkClass = 'inline-flex items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
/** A row of a list inside a flush widget body. */
export const widgetRowClass = 'flex min-w-0 items-center gap-3 px-4 py-2.5 sm:px-5'
export const widgetRowLinkClass = cn(widgetRowClass, 'hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none')

export function WidgetCard({ id, title, icon: Icon, hint, link, actions, loading, error, onRetry, empty, flush, headless, children, className }: {
  /** Also the test id; the heading is `<id>-title`. */ id: string
  title: ReactNode
  icon?: LucideIcon
  /** A short note after the title. */ hint?: ReactNode
  /** Where the widget's full screen is. */ link?: { to: string; label: string }
  /** Controls next to, or instead of, the link. */ actions?: ReactNode
  /** true, or the number of placeholder rows. */ loading?: boolean | number
  error?: unknown; onRetry?: () => void
  /** Shown instead of the children when set (and not loading or failed). */ empty?: ReactNode
  /** No body padding: for lists whose rows reach the card's edges. */ flush?: boolean
  /** TES-817: no title row (a note without a title); the heading stays for screen readers. */ headless?: boolean
  children?: ReactNode; className?: string
}) {
  const pad = 'px-4 py-4 sm:px-5'
  const item = useWidgetItem()
  const heading = `${id}-title-${useId().replace(/:/g, '')}`
  return (
    <section aria-labelledby={heading} className={cn('min-w-0 overflow-hidden rounded-xl border bg-card', className)} data-testid={id}>
      {headless ? <h2 id={heading} className="sr-only">{item?.title || title}</h2> : <div className="flex min-w-0 items-start gap-3 border-b px-4 py-3 sm:px-5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {Icon && <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden data-calm-hide="" />}
          <h2 id={heading} className="text-sm font-semibold [overflow-wrap:anywhere]">{item?.title || title}</h2>
          {hint && <span className="min-w-0 text-xs text-muted-foreground">{hint}</span>}
        </div>
        {(link || actions) && (
          <span className="flex shrink-0 items-center gap-2">
            {actions}
            {link && <Link to={link.to} className={widgetLinkClass}>{link.label}<ArrowRight className="size-3.5" aria-hidden /></Link>}
          </span>
        )}
      </div>}
      {error ? <div className={pad}><ErrorState size="compact" error={error} onRetry={onRetry} /></div>
        : loading ? <div className="space-y-2 p-3" aria-busy="true">{Array.from({ length: loading === true ? 3 : loading }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
        : empty ? <div className={cn(pad, 'text-sm text-muted-foreground')}>{empty}</div>
        : flush ? children : <div className={pad}>{children}</div>}
    </section>
  )
}
