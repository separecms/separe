// TES-527: the desk pane's view settings button and the Filter menu's property rows, without the toolbar's code. The
// view settings panel and the filter rows (ViewToolbar.tsx: the column list's drag and drop, the Query builder's filter
// rows) load when their popover first opens, or when the pointer or focus reaches the button, so the list paints
// without them.
import { lazy, Suspense, type ComponentProps } from 'react'
import { Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { FilterRows as FilterRowsImpl, ViewSettingsProps } from './ViewToolbar'

const load = () => import('./ViewToolbar')
/** Loads the toolbar's code ahead of a click (the pointer or the focus reached a button that opens it). */
export const preloadViewToolbar = () => void load()
const Panel = lazy(() => load().then((m) => ({ default: m.ViewSettingsPanel })))
const Rows = lazy(() => load().then((m) => ({ default: m.FilterRows })))

/** Layout, group, cover and properties of the open view, in one popover. */
export function ViewSettings(props: ViewSettingsProps) {
  return (
    <Popover>
      <Tooltip><TooltipTrigger asChild>
        <PopoverTrigger asChild><Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="View settings" data-testid="view-settings" onPointerEnter={() => void load()} onFocus={() => void load()}><Settings2 /></Button></PopoverTrigger>
      </TooltipTrigger><TooltipContent>Layout and properties</TooltipContent></Tooltip>
      <PopoverContent align="end" className="max-h-[min(36rem,var(--radix-popover-content-available-height))] w-[min(18rem,calc(100vw-1.5rem))] space-y-3 overflow-y-auto p-3" data-testid="view-settings-panel">
        <Suspense fallback={<SettingsSkeleton />}><Panel {...props} /></Suspense>
      </PopoverContent>
    </Popover>
  )
}

/** TES-794 (the Calm look): the same settings inside the list's Display, under a heading of their own. */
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
