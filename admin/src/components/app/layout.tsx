// WS-D 0.12: the Studio's page layout in one place. Every full-page screen is
//   <Page><PageHeader title description actions /> … <SectionCard> … </SectionCard></Page>
// so titles, descriptions, primary actions, widths and spacing match from screen to screen.
// Pane screens (desk, editor, submissions, presentation) keep their own layout but still render one <h1>.
// PageHeader and EmptyState are also exported from ./common, where they lived before; their old props keep working.
import { createContext, useContext, useId, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { Link, type To } from 'react-router'
import { ArrowLeft, SearchX, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** 0.14: one content width for every page (dashboard, lists, settings, media), so screens line up when you switch. */
export const PAGE_WIDTH = "max-w-6xl"

/**
 * A scrolling page inside the project or instance shell: the outer element scrolls (the shell's <main> does not), the
 * inner column is centred with the standard gutters. Extra props (data-testid, drag handlers) go to the outer element.
 */
export function Page({ className, outerClassName, children, ...rest }: HTMLAttributes<HTMLDivElement> & { /** inner column */ className?: string; /** scrolling element */ outerClassName?: string; /** the scrolling element (TES-837: the media library keeps its position) */ ref?: Ref<HTMLDivElement> }) {
  return (
    <div {...rest} className={cn('h-full overflow-y-auto', outerClassName)}>
      <div className={cn('mx-auto w-full space-y-6 px-4 py-6 sm:px-6 sm:py-8', PAGE_WIDTH, className)}>{children}</div>
    </div>
  )
}

/**
 * The one way back to the screen above (a list, Modules & plugins, Projects): "← Label" over the page's title. `to`
 * keeps the list's search; `state` is the router state to restore (the Trash's tab). Long labels truncate.
 */
export function BackLink({ to, state, children, testId = 'detail-back', className }: { to: To; state?: unknown; children: ReactNode; testId?: string; className?: string }) {
  return (
    <Link to={to} state={state} data-testid={testId}
      className={cn('inline-flex max-w-full items-center gap-1 rounded-sm text-sm text-muted-foreground outline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring', className)}>
      <ArrowLeft className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{children}</span>
    </Link>
  )
}

/** 2026-11-22: the heading level of PageHeaders without their own `level`: 2 inside a page with its own <h1>. */
export const HeadingLevel = createContext<1 | 2>(1)

/**
 * The title block of a page: an <h1>, one line (or short paragraph) saying what the page is for, and the page's actions,
 * primary action last. Actions stay top-right from `sm` up however long the description is, and go under it on phones.
 */
export function PageHeader({ title, description, actions, className, back, badge, icon: Icon, bordered, level: own }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string
  /** the way back to the screen above, over the title (BackLink) */ back?: { to: string; label: string; testId?: string }
  /** status next to the title, inside the heading */ badge?: ReactNode
  icon?: LucideIcon
  /** a rule under the header (settings pages) */ bordered?: boolean
  /** 2 for a block inside a page that has its own title (one <h1> per page) */ level?: 1 | 2
}) {
  const inherited = useContext(HeadingLevel)
  const level = own ?? inherited
  const H = level === 2 ? 'h2' : 'h1'
  const header = (
    <header className={cn('flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between', bordered && 'border-b pb-6', !back && className)}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 items-center gap-2">
          {Icon && <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden data-page-header-icon="" />}
          <H className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-semibold tracking-tight [overflow-wrap:anywhere]', level === 2 ? 'text-lg' : 'text-xl')}>{title}{badge}</H>
        </div>
        {description && <div className="max-w-3xl text-sm text-muted-foreground" data-page-description="">{description}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{actions}</div>}
    </header>
  )
  // The way back sits above the title, as on every detail page (BackLink).
  return back ? <div className={cn('space-y-3', className)}><BackLink to={back.to} testId={back.testId}>{back.label}</BackLink>{header}</div> : header
}

/**
 * What to show when a list or page has nothing yet: what is missing, what to do next, and the action that does it.
 * `variant="card"` draws the dashed outline used inside pages; the default is borderless (panes, dialogs).
 */
export function EmptyState({ icon: Icon, title, children, action, className, variant = 'plain', size = 'default', ...rest }: {
  icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode; className?: string; variant?: 'plain' | 'card'
  /** TES-517 (B14): `compact` for a small list inside a card, a form or a dialog (it replaces the hand-built dashed boxes). */
  size?: 'default' | 'compact'
  /** e.g. "status" when the box replaces content that was there (a search with no result). */
  role?: string
} & { [k: `data-${string}`]: string | undefined }) {
  if (size === 'compact') {
    return (
      <div {...rest} className={cn('flex flex-col items-center justify-center gap-2 px-4 py-4 text-center', variant === 'card' && 'rounded-lg border border-dashed', className)}>
        <div className="space-y-0.5">
          <p className="text-sm text-muted-foreground">{Icon && <Icon className="mr-1.5 inline size-4 align-[-0.2em]" aria-hidden />}{title}</p>
          {children && <div className="mx-auto max-w-md text-xs text-muted-foreground">{children}</div>}
        </div>
        {action}
      </div>
    )
  }
  return (
    <div {...rest} className={cn('flex flex-col items-center justify-center gap-3 px-6 py-12 text-center', variant === 'card' && 'rounded-xl border border-dashed', className)}>
      {Icon && <div className="flex size-11 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground"><Icon className="size-5" aria-hidden /></div>}
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        {children && <div className="mx-auto max-w-sm text-sm text-muted-foreground">{children}</div>}
      </div>
      {action}
    </div>
  )
}

/**
 * TES-824: the one empty state of a search or filters that leave nothing: "Nothing matches “…”" (a search) or "Nothing
 * matches these filters", with the button that clears them. `filtered`: filters are on besides the search (the button
 * then clears everything).
 */
export function NoMatches({ query, filtered, onClear, children, size, variant, className }: {
  query?: string; filtered?: boolean; onClear?: () => void; children?: ReactNode
  size?: 'default' | 'compact'; variant?: 'plain' | 'card'; className?: string
}) {
  const q = query?.trim()
  const byFilters = filtered || !q
  return (
    <EmptyState icon={SearchX} role="status" data-testid="no-matches" size={size} variant={variant} className={className}
      title={byFilters ? 'Nothing matches these filters' : `Nothing matches “${q}”`}
      action={onClear && <Button size={size === 'compact' ? 'xs' : 'sm'} variant="outline" onClick={onClear} data-testid="no-matches-clear">{byFilters ? 'Clear filters' : 'Clear search'}</Button>}>
      {children ?? (byFilters ? 'Try another search or filter.' : 'Try other words.')}
    </EmptyState>
  )
}

/**
 * A card with a title row (title, description, actions) and a body; replaces the per-screen Section/Card/Panel copies.
 * Without children it renders the title row only.
 */
export function SectionCard({ title, description, actions, children, footer, className, bodyClassName, id, headingLevel = 2, 'data-testid': testId }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; footer?: ReactNode
  className?: string; bodyClassName?: string; id?: string
  /** On the <section>, for tests */ 'data-testid'?: string
  /** 3 when the card sits under a section that already has an <h2> */ headingLevel?: 2 | 3
}) {
  const titleId = id ? `${id}-title` : undefined
  const H = headingLevel === 3 ? 'h3' : 'h2'
  return (
    <section id={id} aria-labelledby={titleId} data-testid={testId} className={cn('min-w-0 rounded-xl border bg-card', className)}>
      <div className={cn('flex flex-wrap items-start justify-between gap-3 px-4 py-3 sm:px-5 sm:py-4', children !== undefined && children !== null && children !== false && 'border-b')}>
        <div className="min-w-0 flex-1 space-y-0.5"><H id={titleId} className="text-sm font-semibold [overflow-wrap:anywhere]" data-section-card-title="">{title}</H>{description && <div className="text-sm text-muted-foreground">{description}</div>}</div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children !== undefined && children !== null && children !== false && <div className={cn('px-4 py-4 sm:px-5', bodyClassName)}>{children}</div>}
      {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 sm:px-5">{footer}</div>}
    </section>
  )
}

/**
 * One group of a settings form inside a card: its title and description on the left, its fields on the right (stacked
 * below lg). Groups after the first pass `divided` for a rule above. The fields keep one width (max-w-2xl) unless `wide`.
 * Account › Profile and Account › Security use it.
 */
export function SettingsGroup({ title, description, divided, wide, children, className, 'data-testid': testId }: {
  title: ReactNode; description?: ReactNode; divided?: boolean; wide?: boolean; children: ReactNode; className?: string; 'data-testid'?: string
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} data-testid={testId} className={cn('grid gap-x-10 gap-y-4 lg:grid-cols-[15rem_minmax(0,1fr)]', divided && 'border-t pt-6', className)}>
      <div className="min-w-0 space-y-1"><h3 id={id} className="text-sm font-semibold">{title}</h3>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>
      <div className={cn('min-w-0 space-y-5', !wide && 'max-w-2xl')}>{children}</div>
    </section>
  )
}

/** A row of filters, search and view controls above a list. Wraps on phones instead of overflowing. */
export function Toolbar({ children, className, label }: { children: ReactNode; className?: string; /** accessible name, e.g. "Filters" */ label?: string }) {
  return <div role={label ? 'group' : undefined} aria-label={label} className={cn('flex min-w-0 flex-wrap items-center gap-2', className)}>{children}</div>
}

/** Visually hidden page title for pane screens (desk, presentation) whose visible headings are pane titles. */
export function ScreenTitle({ children }: { children: ReactNode }) {
  return <h1 className="sr-only">{children}</h1>
}
