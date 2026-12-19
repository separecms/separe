// TES-518: the one card shell of dashboard widgets (built-in and plugin): a title row (an icon, the title, a short
// count or status, the link to the widget's screen), then the body in one of four states: loading, error (with Try
// again), empty (one quiet line, never an empty box), or the content. TES-725: a placed widget's own heading (a
// project admin's title) replaces the widget's, and two cards of one widget keep their own heading ids.
// The dashboard editor (./widget-edit.tsx): in a tile the card takes the drag handle and the controls into its title
// row in place of the link, and its body is an inert preview, cut off at a height with a fade.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useWidgetItem } from '@/lib/dashboards'
import { Link } from 'react-router'
import { ArrowRight, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { useWidgetEdit } from './widget-edit'

export const widgetLinkClass = 'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
/** A row of a list inside a flush widget body. */
export const widgetRowClass = 'flex min-w-0 items-center gap-3 px-4 py-2.5 sm:px-5'
export const widgetRowLinkClass = cn(widgetRowClass, 'transition-colors hover:bg-accent/50 focus-visible:bg-accent focus-visible:outline-none')

/** The icon of a widget's title row (and of the editor's tiles and picker): a quiet square. */
export function WidgetIcon({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return (
    <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground', className)} aria-hidden data-calm-hide="">
      <Icon className="size-4" />
    </span>
  )
}

export function WidgetCard({ id, title, icon: Icon, hint, link, actions, loading, error, onRetry, empty, flush, headless, children, className }: {
  /** Also the test id; the heading is `<id>-title`. */ id: string
  title: ReactNode
  icon?: LucideIcon
  /** A short count or status after the title. */ hint?: ReactNode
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
  const edit = useWidgetEdit()
  const heading = `${id}-title-${useId().replace(/:/g, '')}`
  const name = item?.title || title
  const body = error ? <div className={pad}><ErrorState size="compact" error={error} onRetry={onRetry} /></div>
    : loading ? <div className="space-y-2.5 px-4 py-4 sm:px-5" aria-busy="true">{Array.from({ length: loading === true ? 3 : loading }, (_, i) => <Skeleton key={i} className="h-9 rounded-md" />)}</div>
    : empty ? <div className="px-4 py-4 text-sm text-muted-foreground sm:px-5" data-widget-empty="">{empty}</div>
    : flush ? children : <div className={pad}>{children}</div>
  const showTitle = !headless || !!edit
  return (
    <section aria-labelledby={heading} className={cn('flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs', className)} data-testid={id}>
      {showTitle ? (
        <div className="flex min-h-12 min-w-0 items-center gap-2.5 border-b px-4 py-2 sm:px-5">
          {edit?.handle}
          {Icon && !edit && <WidgetIcon icon={Icon} />}
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 id={heading} className="min-w-0 truncate text-sm font-semibold" title={edit ? String(edit.title) : undefined}>{headless && edit ? edit.title : name}</h2>
            {hint && !edit && <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>}
          </div>
          {edit ? edit.controls : (link || actions) && (
            <span className="-mr-2 flex shrink-0 items-center gap-1">
              {actions}
              {link && <Link to={link.to} className={widgetLinkClass}>{link.label}<ArrowRight className="size-3.5" aria-hidden /></Link>}
            </span>
          )}
        </div>
      ) : <h2 id={heading} className="sr-only">{name}</h2>}
      {edit ? <EditPreview>{body}</EditPreview> : body}
    </section>
  )
}

/** The body of a card in the editor: inert (the tile's controls are the only ones), cut off with a fade when it is tall. */
function EditPreview({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setCut(el.scrollHeight > el.clientHeight + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={ref} inert className="pointer-events-none relative max-h-80 overflow-hidden select-none" aria-hidden>
      {children}
      {cut && <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-card to-transparent" />}
    </div>
  )
}
