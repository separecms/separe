// TES-527: the view settings in a Content list's Display and the Filter's property rows, without the toolbar's code.
// The view settings panel and the filter rows (ViewToolbar.tsx: the column list's drag and drop, the Query builder's
// filter rows) load when they first open, or when the pointer or focus reaches the button, so the list paints without
// them.
import { lazy, Suspense, type ComponentProps } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import type { FilterRows as FilterRowsImpl, ViewSettingsProps } from './ViewToolbar'

const load = () => import('./ViewToolbar')
/** Loads the toolbar's code ahead of a click (the pointer or the focus reached a button that opens it). */
export const preloadViewToolbar = () => void load()
const Panel = lazy(() => load().then((m) => ({ default: m.ViewSettingsPanel })))
const Rows = lazy(() => load().then((m) => ({ default: m.FilterRows })))

/** TES-794: the open view's layout and properties inside the list's Display, under a heading of their own. */
export function ViewSettingsBody(props: ViewSettingsProps) {
  return <Suspense fallback={<SettingsSkeleton />}><div className="space-y-3 border-t pt-3" data-testid="view-settings-panel"><Panel {...props} /></div></Suspense>
}

/** The view's own filter rows in the list's Filter menu. */
export function FilterRows(props: ComponentProps<typeof FilterRowsImpl>) {
  return (
    <Suspense fallback={<div className="space-y-1.5" aria-busy="true"><Skeleton className="h-8" /><Skeleton className="h-8 w-32" /></div>}>
      <Rows {...props} />
    </Suspense>
  )
}

function SettingsSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true">
      <Skeleton className="h-3 w-16" />
      <div className="grid grid-cols-2 gap-1.5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8" />)}</div>
      <div className="space-y-1.5 border-t pt-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-7" />)}</div>
    </div>
  )
}
