// 2026-11-16 (owner): the building blocks of a detail page that replaced a side sheet (an activity event, an email,
// an AI call, an assistant conversation), after Server admin › Users › <user>: a back link to the list that
// keeps its search and filters, a header with the title, badges and the actions, facts as a definition list, sections
// as cards, and the loading, not-found and error states. Pure helpers: lib/detail-pages.ts.
import type { ReactNode } from 'react'
import { Link, type To } from 'react-router'
import { type LucideIcon } from 'lucide-react'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { cn } from '@/lib/utils'

export { BackLink } from './layout'

/** Back link, then the leading avatar or icon, the <h1> with its badges, a line under it, and the actions (wrapping under it on phones). */
export function DetailHeader({ back, leading, icon: Icon, title, badges, subtitle, actions }: {
  back: ReactNode
  /** A picture of who or what it is (an avatar), left of the title block. A plain symbol goes in `icon`. */
  leading?: ReactNode
  /** A symbol before the title, as PageHeader draws it (TES-820: no boxed icons, one header style in the Studio). */
  icon?: LucideIcon
  title: ReactNode; badges?: ReactNode; subtitle?: ReactNode; actions?: ReactNode
}) {
  return (
    <header className="space-y-3">
      {back}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          {leading && <div className="shrink-0">{leading}</div>}
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {Icon && <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden data-page-header-icon="" />}
              <h1 className="text-xl leading-snug font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
              {badges && <div className="flex flex-wrap items-center gap-1.5 text-xs">{badges}</div>}
            </div>
            {subtitle && <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{subtitle}</div>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end" data-testid="detail-actions">{actions}</div>}
      </div>
    </header>
  )
}

/** Facts in two columns from `sm` up: a label over its value. */
export function Facts({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn('grid gap-x-6 gap-y-4 sm:grid-cols-2', className)}>{children}</dl>
}
export function Fact({ label, children, mono, wide, testId }: { label: string; children: ReactNode; mono?: boolean; wide?: boolean; testId?: string }) {
  return (
    <div className={cn('min-w-0', wide && 'sm:col-span-2')} data-testid={testId}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cn('mt-1 text-sm [overflow-wrap:anywhere]', mono && 'font-mono text-xs')}>{children}</dd>
    </div>
  )
}

/** A moment, relative ("5 minutes ago") over the exact time and zone, in a <time>. */
export function When({ iso, exact, note }: { iso: string; exact: string; note?: ReactNode }) {
  return (
    <span className="block">
      <time dateTime={iso} className="block">{ago(iso)}</time>
      <span className="block text-xs text-muted-foreground tabular-nums">{exact}</span>
      {note && <span className="block text-xs text-muted-foreground">{note}</span>}
    </span>
  )
}

/** The page while it loads: back link, a title and two cards. */
export function DetailSkeleton({ back, label, testId, cards = 2 }: { back: ReactNode; label: string; testId: string; cards?: number }) {
  return (
    <div className="space-y-6" aria-busy="true" aria-label={label} data-testid={testId} data-state="loading">
      {back}
      <div className="flex items-center gap-3"><Skeleton className="size-10 rounded-full" /><div className="space-y-2"><Skeleton className="h-6 w-64 max-w-[70vw]" /><Skeleton className="h-4 w-40" /></div></div>
      {Array.from({ length: cards }, (_, i) => <Skeleton key={i} className="h-48 rounded-xl" />)}
    </div>
  )
}

/** Not found (a 404, or an id the list does not have) or another error with Retry. */
export function DetailMissing({ back, testId, missing, icon, title, children, backTo, backLabel, heading, error, onRetry }: {
  back: ReactNode; testId: string; missing: boolean; icon: LucideIcon; title: string; children: ReactNode; backTo: To; backLabel: string
  heading: string; error?: unknown; onRetry?: () => void
}) {
  return (
    <div className="space-y-6" data-testid={testId} data-state={missing ? 'not-found' : 'error'}>
      {back}
      {missing ? (
        <EmptyState variant="card" icon={icon} title={title} action={<Button variant="outline" asChild><Link to={backTo}>{backLabel}</Link></Button>}>{children}</EmptyState>
      ) : <><h1 className="text-xl font-semibold tracking-tight">{heading}</h1><ErrorState error={error} onRetry={onRetry} /></>}
    </div>
  )
}

/**
 * A compact facts list for a page's side column (2026-11-16, the activity event page): one row per fact, the label on
 * the left and the value on the right, in one card. Technical ids go in `ids`, under a quiet heading, each with Copy.
 */
export function FactList({ children, ids, label = 'Details', testId }: { children: ReactNode; ids?: ReactNode; label?: string; testId?: string }) {
  return (
    <section aria-label={label} className="min-w-0 rounded-xl border bg-card" data-testid={testId}>
      <dl className="divide-y">{children}</dl>
      {ids && (
        <div className="border-t bg-muted/30 px-4 py-3">
          <h2 className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Technical ids</h2>
          <dl className="space-y-1">{ids}</dl>
        </div>
      )}
    </section>
  )
}
export function FactRow({ label, children, mono, testId }: { label: string; children: ReactNode; mono?: boolean; testId?: string }) {
  return (
    <div className="grid min-w-0 grid-cols-[5.25rem_minmax(0,1fr)] items-baseline gap-3 px-4 py-2.5" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 text-sm [overflow-wrap:anywhere]', mono && 'font-mono text-xs')}>{children}</dd>
    </div>
  )
}
/** A technical id with a Copy button (event id, actor id, request id). */
export function IdRow({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="grid min-w-0 grid-cols-[5.25rem_minmax(0,1fr)_auto] items-center gap-x-3" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate font-mono text-xs" title={value}>{value}</dd>
      <CopyButton text={value} label={`Copy ${label.toLowerCase()}`} size="icon-sm" variant="ghost" className="size-7 text-muted-foreground" />
    </div>
  )
}

/**
 * The "Technical ids" card at the foot of a detail page (an activity event, a backup): one row per id with Copy, for
 * agents, the API and the CLI. Rows without a value are left out; the third item of a row is its test id.
 */
export function TechnicalIds({ ids, description, testId }: { ids: [label: string, value: string | null | undefined, testId: string][]; description?: ReactNode; testId?: string }) {
  return (
    <SectionCard title="Technical ids" description={description} bodyClassName="p-0 sm:p-0">
      <dl className="divide-y" data-testid={testId}>
        {ids.filter(([, v]) => !!v).map(([label, v, rowTestId]) => (
          <div key={label} className="flex min-w-0 items-center gap-3 px-4 py-2 sm:px-5" data-testid={rowTestId}>
            <dt className="w-20 shrink-0 text-xs text-muted-foreground">{label} id</dt>
            <dd className="min-w-0 flex-1 font-mono text-xs break-all">{v}</dd>
            <CopyButton text={v!} label={`Copy ${label.toLowerCase()} id`} size="icon-sm" variant="ghost" className="size-7 shrink-0 text-muted-foreground" />
          </div>
        ))}
      </dl>
    </SectionCard>
  )
}

/**
 * A card of facts in a page's main column (a backup, an activity event): a heading, then one row per fact, the label
 * left and the value right (stacked on phones). FactCardRow's `hint` is a quiet line under the value.
 */
export function FactCard({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="min-w-0 rounded-xl border bg-card" aria-labelledby={testId ? `${testId}-h` : undefined} data-testid={testId}>
      <h2 id={testId ? `${testId}-h` : undefined} className="border-b px-4 py-3 text-sm font-semibold sm:px-5">{title}</h2>
      <dl className="divide-y">{children}</dl>
    </section>
  )
}
export function FactCardRow({ label, children, hint, testId }: { label: string; children: ReactNode; hint?: ReactNode; testId?: string }) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:px-5" data-testid={testId}>
      <dt className="text-xs text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</dd>
    </div>
  )
}
