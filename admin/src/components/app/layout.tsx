// WS-D 0.12: the Studio's page layout in one place. Every full-page screen is
//   <Page><PageHeader title description actions /> … <SectionCard> … </SectionCard></Page>
// so titles, descriptions, primary actions, widths and spacing match from screen to screen.
// Pane screens (desk, editor, submissions, presentation) keep their own layout but still render one <h1>.
// PageHeader and EmptyState are also exported from ./common, where they lived before; their old props keep working.
import { createContext, useContext, useId, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { Link, type To } from 'react-router'
import { ArrowLeft, ChevronRight, SearchX, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * TES-880, 2026-12-21 (owner: "wherever full width fits, use it"): one width rule, by what a page shows:
 * - PAGE_WIDTH (wide, the default): every page of a tool: its lists, tables, boards, calendars, logs, charts and
 *   dashboards, and the page of one of its items (a discussion, a release, an activity event, a deleted item, an
 *   email, a translation job, a run). Header, breadcrumb and content share one left edge; an item's side column sits at
 *   the right edge (`lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]`).
 * - READING_WIDTH (narrow): forms: every section of Settings and Organization settings (their lists and item pages
 *   included, the Settings pattern), Account, and Server admin's pages of forms. Server admin's lists, logs and charts
 *   (Users, Organizations, Modules & plugins, Approvals, Activity, Health, Live traffic, AI › Usage…) and their items'
 *   pages take PAGE_WIDTH (`wide` in screens/instance/nav.ts), as an organization's tool pages do.
 * - READING_MEASURE: text people read (a discussion's posts, a description) keeps a comfortable line length inside a
 *   wide page; the page itself does not get narrower for it.
 * A narrow column starts at the same left edge as a wide one (it only ends earlier), so a page's title never jumps
 * sideways between a hub's pages, and no page is a centred column with empty room on both sides. Pages pick one with
 * <Page width>, or pageColumn() for a column of their own; nothing else sets a max-width on a page column.
 */
export const PAGE_WIDTH = 'max-w-[110rem]'
export const READING_WIDTH = 'max-w-5xl'
export const READING_MEASURE = 'max-w-[75ch]'
export type PageWidth = 'wide' | 'narrow'
/** A narrow column's left margin: where a centred PAGE_WIDTH column starts in the same room (0 until the room is wider). */
const NARROW_COLUMN = 'mr-auto ml-[max(0px,calc((100%_-_110rem)/2))] max-w-5xl'
/** The classes of a page column: its width and the standard gutters (`px-4 sm:px-6`). Add the vertical padding. */
export const pageColumn = (w: PageWidth = 'wide') => cn('w-full px-4 sm:px-6', w === 'narrow' ? NARROW_COLUMN : `mx-auto ${PAGE_WIDTH}`)

/**
 * A scrolling page inside the project or instance shell: the outer element scrolls (the shell's <main> does not), the
 * inner column has the standard gutters and the width of the rule above. Extra props (data-testid, drag handlers) go to
 * the outer element.
 */
export function Page({ className, outerClassName, children, width, ...rest }: HTMLAttributes<HTMLDivElement> & { /** inner column */ className?: string; /** scrolling element */ outerClassName?: string; /** the scrolling element (TES-837: the media library keeps its position) */ ref?: Ref<HTMLDivElement>
  /** the width rule above: `wide` (every tool page, an item's page too) unless the page belongs to a hub of forms */ width?: PageWidth }) {
  return (
    <div {...rest} className={cn('h-full overflow-y-auto', outerClassName)}>
      <div className={cn('space-y-6 py-6 sm:py-8', pageColumn(width), className)} data-page-width={width ?? 'wide'}>{children}</div>
    </div>
  )
}

/** TES-880: one step of the breadcrumb above a page's title: where the page sits (a link up), the page itself is the <h1>. */
export interface Crumb { label: string; to?: To; testId?: string }

/**
 * TES-880: the trail of the open page, set by the shell (project, organization, Server admin) and by hubs that add a
 * level (Settings › API). Every level-1 PageHeader draws it above its title, so every screen has breadcrumb, <h1>, tabs.
 */
export const PageTrail = createContext<Crumb[]>([])

/**
 * TES-880: where a hub's tabs go: under the <h1> of the page inside it. Settings sets it (its sections' tabs), the
 * level-1 PageHeader of the section's page fills it with an element the hub portals the tabs into.
 */
export const PageTabsSlot = createContext<((el: HTMLElement | null) => void) | null>(null)

/** The trail as a breadcrumb: links up, separated by chevrons. Shells and pane screens with their own header use it too. */
export function PageCrumbs({ crumbs: own, className }: { crumbs?: Crumb[]; className?: string }) {
  const ctx = useContext(PageTrail)
  const crumbs = own ?? ctx
  if (!crumbs.length) return null
  return (
    <nav aria-label="Breadcrumb" className={cn('min-w-0 text-sm text-muted-foreground', className)} data-testid="page-breadcrumb">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
        {crumbs.map((c, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1">
            {i > 0 && <ChevronRight className="size-3.5 shrink-0 opacity-60" aria-hidden />}
            {c.to
              ? <Link to={c.to} data-testid={c.testId} className="truncate rounded-sm outline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">{c.label}</Link>
              : <span className="truncate" data-testid={c.testId}>{c.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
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
  const slot = useContext(PageTabsSlot)
  const crumbs = useContext(PageTrail)
  const header = (
    <header className={cn('flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between', bordered && !(slot && level === 1) && 'border-b pb-6', !back && className)}>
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
  // TES-880: one order on every screen: the breadcrumb (or, on an item's page, the way back to its list), the <h1>, then
  // the tabs (a hub's, portalled into the slot; a screen's own PageTabs follow the header).
  if (level === 2) return back ? <div className={cn('space-y-3', className)}><BackLink to={back.to} testId={back.testId}>{back.label}</BackLink>{header}</div> : header
  const above = back ? <BackLink to={back.to} testId={back.testId}>{back.label}</BackLink> : crumbs.length ? <PageCrumbs crumbs={crumbs} /> : null
  if (!above && !slot) return header
  return (
    <div className={cn('space-y-3', back && className)} data-page-header="">{/* with tabs, their line is the rule under the header */}
      {above}{header}
      {slot && <div ref={slot} data-page-tabs="" className="empty:hidden" />}
    </div>
  )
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
