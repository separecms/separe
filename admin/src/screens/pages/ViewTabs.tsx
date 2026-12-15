// C14 (TES-517): the view tabs of a type's document list, in the desk pane and in the full-width database: one tab per
// saved view (shared first, then personal ones), the open view's menu (rename, duplicate, follow, CSV, delete) and "+ Add view"
// with every layout (TES-522: table, board, list, gallery, calendar, timeline, map, chart, record; TES-825: a layout the
// type has no field for is not offered), for everyone or only for me. TES-825: unsaved changes of the open view are
// saved or reset from its tab's ⋯, and the tab says "Edited". TES-636: the desk pane shows the strip only once
// the type has a second view, and offers Add view in the list's menu (AddViewSub).
import { lazy, Suspense } from 'react'
import { CalendarDays, ChartColumn, Copy, Download, FileSpreadsheet, FormInput, GanttChart, Kanban, LayoutGrid, List, Loader2, MapPinned, MoreHorizontal, PencilLine, Plus, Table2, Trash2, UserRound, type LucideIcon } from 'lucide-react'
import { useScrollFade } from '@/lib/hooks'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { openCsvImport } from '@/components/csv/store' // TES-489
import { ActionItems } from '@/components/app/ActionItems'
import { useScreenActions } from '@/lib/actions'
import { usePinAction } from '@/lib/pins' // TES-779
import { pinTarget } from '@/lib/nav-rules'
import { LAYOUTS, type ViewLayout } from './model'
import type { ViewState } from './viewState'
import { UnsavedItems } from './ViewNotices'
import { FollowViewItem } from './FollowView' // TES-843

// TES-527: the rename dialog loads when it opens, so the desk's list paints without it.
const RenameViewDialog = lazy(() => import('./RenameViewDialog').then((m) => ({ default: m.RenameViewDialog })))

export const LAYOUT_ICON: Record<ViewLayout, LucideIcon> = { table: Table2, board: Kanban, list: List, gallery: LayoutGrid, calendar: CalendarDays, timeline: GanttChart, map: MapPinned, chart: ChartColumn, record: FormInput }

/** The layouts of "Add view": for everyone (people who may save views), with "Only for me" in a submenu. */
function AddViewItems({ s }: { s: ViewState }) {
  const item = (kind: ViewLayout, personal: boolean) => {
    const l = LAYOUTS.find((x) => x.id === kind)!
    const Icon = LAYOUT_ICON[kind]
    // TES-825: a layout the type has no field for (a map without a location, a timeline or calendar without a date) is not offered.
    if (s.unavailable[kind]) return null
    return (
      <DropdownMenuItem key={`${kind}-${personal}`} onSelect={() => s.addView(kind, personal)} data-testid={personal ? `view-add-personal-${kind}` : `view-add-${kind}`}>
        <Icon /><span className="flex-1">{l.label}</span>
      </DropdownMenuItem>
    )
  }
  // TES-730: each layout once. People who may save views add one for everyone from the list and
  // find "Only for me" in a submenu; the others get their personal layouts in the list itself.
  if (!s.canSave) return (
    <>
      <DropdownMenuLabel className="text-xs text-muted-foreground">New view, only for me</DropdownMenuLabel>
      {LAYOUTS.map((l) => item(l.id, true))}
    </>
  )
  return (
    <>
      <DropdownMenuLabel className="text-xs text-muted-foreground">New view for everyone</DropdownMenuLabel>
      {LAYOUTS.map((l) => item(l.id, false))}
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger data-testid="view-add-personal"><UserRound />Only for me</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto">
          {LAYOUTS.map((l) => item(l.id, true))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}

/** TES-636: "Add view" as a submenu of the desk list's menu. */
export function AddViewSub({ s }: { s: ViewState }) {
  const p = useProject()
  if (!p.can('content:read') || s.viewsQ.isLoading) return null
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={s.busy === 'add'} data-testid="view-add">{s.busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />}Add view</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto">
        <AddViewItems s={s} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** TES-636: the type has more than one view (the desk pane shows the tab strip only then). */
export const hasSeveralViews = (s: ViewState) => s.views.length > 1

export function ViewTabs({ s, compact, after, menuAdd, invalid = false }: {
  s: ViewState
  /** The open view's changes cannot be saved (a filter without a value). */ invalid?: boolean
  /** The desk pane: a tighter row. */ compact?: boolean
  /** At the row's end (the pane's view settings). */ after?: React.ReactNode
  /** Add view is in the list's menu (AddViewSub), not in the strip. */ menuAdd?: boolean
}) {
  const p = useProject()
  const { views, view, draft, dirty, drafts, viewsQ, canSave, canKeep } = s
  // TES-779: pin the open view to the sidebar, from its ⋯ and from ⌘K (lib/actions.ts `view.pin`).
  const viewLabel = view ? `${s.typeDef.title ?? s.type} · ${view.name}` : ''
  const pin = usePinAction(p, 'view.pin', view ? pinTarget.view(s.type, view.id) : null, viewLabel)
  useScreenActions('view', pin ? { kind: 'place', key: `view:${s.type}`, title: viewLabel, actions: [pin] } : null)
  const tabsFade = useScrollFade<HTMLDivElement>() // a narrow pane: the edge with more views fades
  return (
    <>
      <div className={cn('flex shrink-0 items-end gap-1 border-b', compact ? 'px-2 pt-1.5' : 'px-3 pt-3 sm:px-5')}>
        {/* relative: the screen-reader labels (sr-only, absolutely placed) of tabs scrolled out of view stay inside the strip, not past the page edge */}
        <div ref={tabsFade} className="relative flex min-w-0 flex-1 items-end gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Views" data-testid="view-tabs">
          {viewsQ.isLoading && [0, 1].map((i) => <Skeleton key={i} className="mb-1.5 h-7 w-20" />)}
          {views.map((v) => {
            const active = v.id === view?.id
            const VIcon = LAYOUT_ICON[(active && draft ? draft.kind : v.kind) as ViewLayout] ?? Table2
            return (
              <div key={v.id} className={cn('group/tab -mb-px flex shrink-0 items-center border-b-2', active ? 'border-foreground' : 'border-transparent')}>
                <button type="button" role="tab" aria-selected={active} onClick={() => s.select(v.id)} data-testid="view-tab" data-view={v.id} data-layout={active && draft ? draft.kind : v.kind}
                  className={cn('flex items-center gap-1.5 rounded-t-md px-2 text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50', compact ? 'h-8' : 'h-9', active ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                  <VIcon className="size-4" data-calm-hide="" />{active && drafts[v.id] ? draft!.name : v.name}
                  {active && dirty && <span className="text-xs font-normal text-muted-foreground" data-testid="view-unsaved">Edited<span className="sr-only"> (unsaved changes: save them from the view's actions)</span></span>}
                  {v.personal && <Tooltip><TooltipTrigger asChild><UserRound className="size-3.5 text-muted-foreground" aria-label="Personal view" data-testid="view-personal" /></TooltipTrigger><TooltipContent>Only you see this view</TooltipContent></Tooltip>}
                </button>
                {active && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant={dirty ? 'secondary' : 'ghost'} size="icon-xs" className={cn(!dirty && 'text-muted-foreground')} aria-label={`Actions for the view ${v.name}`} data-testid="view-actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-52">
                      <UnsavedItems s={s} invalid={invalid} />
                      {canKeep(v) && <DropdownMenuItem onSelect={() => s.setRenaming(v)}><PencilLine />Rename</DropdownMenuItem>}
                      <DropdownMenuItem onSelect={() => s.duplicateView(v)}><Copy />{canSave || v.personal ? 'Duplicate' : 'Duplicate for me'}</DropdownMenuItem>
                      {pin && <ActionItems actions={[pin]} />}
                      <FollowViewItem viewId={v.id} name={v.name} />
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={s.exportCsv} data-testid="view-export-csv"><Download />Export CSV</DropdownMenuItem>
                      {canSave && <DropdownMenuItem onSelect={() => openCsvImport(s.type)} data-testid="view-import-csv"><FileSpreadsheet />Import CSV…</DropdownMenuItem>}
                      {!v.default && canKeep(v) && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => s.deleteView(v)}><Trash2 />Delete</DropdownMenuItem></>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )
          })}
          {!menuAdd && p.can('content:read') && !viewsQ.isLoading && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className={cn('mb-1 shrink-0 text-muted-foreground', compact && 'h-7 px-2')} disabled={s.busy === 'add'} data-testid="view-add" aria-label="Add view">
                  {s.busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />}<span className={cn(compact && 'sr-only')}>Add view</span>
                </Button>
              </DropdownMenuTrigger>
              {/* No closing animation: a view is added before it would end, and reopening the menu meanwhile must not lose the focus. */}
              <DropdownMenuContent align="start" className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto data-[state=closed]:animate-none">
                <AddViewItems s={s} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {after && <div className="mb-1 flex shrink-0 items-center">{after}</div>}
      </div>
      {s.renaming && <Suspense fallback={null}><RenameViewDialog view={s.renaming} onClose={() => s.setRenaming(null)} onRename={s.renameView} /></Suspense>}
      {s.busy === 'export' && <span className="sr-only" role="status">Exporting…</span>}
    </>
  )
}
