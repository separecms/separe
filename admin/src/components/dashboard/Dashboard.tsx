// TES-518, TES-640, TES-725: one dashboard (instance, organization or project) as the person sees it. The server sends
// the widgets this person may see, in order; a dashboard nobody arranged draws them in one grid, a project dashboard a
// project admin arranged in its sections. A widget that has nothing to show renders nothing and takes no cell; on an
// arranged dashboard (TES-817) it keeps its cell with an all-clear line instead, so the layout has no holes.
import { LayoutGrid } from 'lucide-react'
import { useDashboard, type DashboardScope } from '@/lib/dashboards'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DashboardGrid } from './DashboardGrid'
import { DashboardSections, GRID_CLASS } from './Sections'
import { cn } from '@/lib/utils'
import { widgetNode } from './render'
import type { DashboardContexts, DashboardItem } from './types'

/** The widgets of a dashboard, with loading, error and empty states. */
export function DashboardBody<S extends DashboardScope>({ scope, id, enabled = true, ctx, label, testId, exclude, emptyAction, tab }: {
  scope: S; id: string | null; enabled?: boolean; ctx: DashboardContexts[S]; label: string; testId: string
  /** TES-817 (K2): the tab shown (left out: the first this person may open). */
  tab?: string
  /** Widget ids another dashboard on the same page already shows. */
  exclude?: readonly string[]
  /** TES-725: what an admin can do about an empty dashboard (Edit dashboard). */
  emptyAction?: React.ReactNode
}) {
  const q = useDashboard(scope, id, enabled, tab)
  if (q.error) return <ErrorState error={q.error} onRetry={() => { void q.refetch() }} />
  if (q.isLoading || !q.data) return <GridSkeleton />
  const tabs = q.data.tabs ?? []
  const shown = q.data.widgets.filter((w) => !exclude?.includes(w.id))
  const cells = new Map(shown.flatMap((w) => {
    const node = widgetNode(scope, id, ctx, w, q.data!.dashboard.custom)
    return node ? [[w.key ?? w.id, { id: w.id, key: w.key ?? w.id, width: w.width, node } satisfies DashboardItem] as const] : [] // a widget this Studio does not draw yet
  }))
  if (!cells.size) {
    return (
      <EmptyState icon={LayoutGrid} variant="card" title="Nothing on this dashboard yet" data-testid={`${testId}-empty`} action={emptyAction}>
        {q.data.dashboard.editable ? 'Add widgets: recent edits, saved views, numbers, notes and links.' : 'The widgets here follow your role. Ask an admin if you miss something.'}
      </EmptyState>
    )
  }
  // TES-817: a project nobody arranged may show its use case's template, in sections too.
  if (q.data.dashboard.custom || tabs.length > 1 || q.data.sections.length > 1 || q.data.sections.some((s) => s.title)) {
    const sections = q.data.sections.map((s) => ({ key: s.key, title: s.title, cells: s.widgets.flatMap((w) => cells.get(w.key) ?? []) }))
    return <DashboardSections sections={sections} label={label} testId={testId} />
  }
  return <DashboardGrid items={[...cells.values()]} label={label} testId={testId} />
}

export function GridSkeleton() {
  const card = (cls: string, rows: number) => (
    <div className={cn('overflow-hidden rounded-xl border bg-card', cls)}>
      <div className="flex items-center gap-2.5 border-b px-5 py-3"><Skeleton className="size-7 rounded-md" /><Skeleton className="h-4 w-32" /></div>
      <div className="space-y-2.5 p-5">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-9 rounded-md" />)}</div>
    </div>
  )
  return (
    <div className={GRID_CLASS} aria-busy="true" aria-label="Loading the dashboard">
      {card('md:col-span-12', 1)}{card('md:col-span-6', 3)}{card('md:col-span-6', 3)}
    </div>
  )
}
