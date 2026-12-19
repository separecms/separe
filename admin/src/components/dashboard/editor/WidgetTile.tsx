// One placed widget in the dashboard editor: the widget itself, live, with a slim edit chrome in its title row (the
// drag handle; the width; its title and settings; the menu with Move up, Move down, Move to a section and Remove).
// The widget's card draws the chrome (../widget-edit.tsx); a widget without a card of its own, one that has nothing to
// show right now, or any tile while a widget is dragged gets a compact card from here with the same chrome.
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, CornerDownRight, EyeOff, GripVertical, MoreHorizontal, Settings2, Trash2 } from 'lucide-react'
import { WIDTHS, GRID_COLUMNS, widthLabel, type CatalogWidget, type DefinitionItem } from '@/lib/dashboards'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { WidgetEditContext, type WidgetEdit } from '../widget-edit'
import { WidgetIcon } from '../WidgetCard'
import { widthClass } from '../Sections'
import { widgetIcon } from '../registry'
import { Tip } from './tip'
import { widgetTitle } from './model'

export interface TileActions {
  onWidth: (width: number) => void
  onSettings: () => void
  onRemove: () => void
  onMove: (by: -1 | 1) => void
  onMoveTo: (section: string) => void
}

export function WidgetTile({ item, def, section, sections, preview, compact, about, missing, error, canUp, canDown, ...on }: TileActions & {
  item: DefinitionItem; def: CatalogWidget | undefined; section: string
  /** The other sections of the tab, for Move to. */ sections: { key: string; name: string }[]
  /** The widget drawn live (null: none to draw). */ preview: ReactNode
  /** A widget is being dragged: every tile is its compact card, so the drop places are easy to read. */ compact: boolean
  /** A few words on what it shows, for the compact card. */ about: string | null
  missing: boolean; error: boolean; canUp: boolean; canDown: boolean
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.key, data: { section } })
  const title = item.title?.trim() || (def ? widgetTitle(def) : item.widget)
  const [claims, setClaims] = useState(0)
  const claim = useCallback(() => { setClaims((n) => n + 1); return () => setClaims((n) => n - 1) }, [])
  const live = !compact && !!preview && !!def && !missing
  const claimed = live && claims > 0

  const handle = (
    <Tip label="Drag to move. With the keyboard: Space, then the arrow keys, then Space.">
      <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${title}`} data-tile-focus
        className="-ml-1.5 flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing">
        <GripVertical className="size-4" aria-hidden />
      </button>
    </Tip>
  )
  const controls = (
    <span className="-mr-2 flex shrink-0 items-center gap-0.5">
      {def && <WidthMenu width={item.width} onWidth={on.onWidth} title={title} />}
      {def && (
        <Tip label="Title and settings">
          <Button variant="ghost" size="icon-sm" className="size-7" aria-label={`Settings of ${title}`} onClick={on.onSettings} data-testid="dashboard-editor-settings"><Settings2 /></Button>
        </Tip>
      )}
      <DropdownMenu>
        <Tip label="Move or remove">
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="size-7" aria-label={`Actions of ${title}`} data-testid="dashboard-editor-tile-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem disabled={!canUp} onSelect={() => on.onMove(-1)} data-testid="dashboard-editor-up"><ArrowUp />Move up</DropdownMenuItem>
          <DropdownMenuItem disabled={!canDown} onSelect={() => on.onMove(1)} data-testid="dashboard-editor-down"><ArrowDown />Move down</DropdownMenuItem>
          {sections.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><CornerDownRight />Move to section</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {sections.map((s) => <DropdownMenuItem key={s.key} onSelect={() => on.onMoveTo(s.key)} data-testid={`dashboard-editor-move-to-${s.key}`}>{s.name}</DropdownMenuItem>)}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={on.onRemove} data-testid="dashboard-editor-remove"><Trash2 />Remove</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
  const edit = useMemo<WidgetEdit>(() => ({ handle, controls, title, claim }), [handle, controls, title, claim])

  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} data-edit-key={item.key} data-widget={item.widget} data-width={item.width}
      className={cn('@container min-w-0 list-none', widthClass(item.width), isDragging && 'relative z-10')}>
      {isDragging ? (
        // Where the widget lands: the dragged tile's place, outlined; its handle stays (the keyboard drags it, aria-pressed).
        <div className="flex h-full min-h-24 flex-col overflow-hidden rounded-xl border-2 border-dashed border-primary/60 bg-primary/5 [&_[data-tile-title]]:opacity-60">
          <TileHeader icon={null} handle={handle} controls={null} title={title} />
          <p className="flex flex-1 items-center justify-center px-4 py-2 text-xs font-medium text-primary" aria-hidden>Drops here</p>
        </div>
      ) : (
        <div className={cn('flex h-full min-w-0 flex-col rounded-xl', error && 'ring-2 ring-destructive ring-offset-2 ring-offset-background')}>
          <WidgetEditContext.Provider value={live ? edit : null}>
            {/* One tree whether or not the card claims the chrome, so the widget is never mounted twice. */}
            <div className={cn('flex min-w-0 flex-1 flex-col', !claimed && 'overflow-hidden rounded-xl border bg-card shadow-xs', !claimed && (!def || missing) && 'border-destructive/50')}>
              {!claimed && <TileHeader icon={def ? <WidgetIcon icon={widgetIcon(def.id)} className="@max-[20rem]:hidden" /> : null} handle={handle} controls={controls} title={title} />}
              {!def ? <p className="px-4 py-3 text-sm text-destructive sm:px-5">This widget is not available any more. Remove it.</p>
                : missing ? (
                  <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm sm:px-5">
                    <span className="text-destructive">It needs its settings.</span>
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={on.onSettings}>Set it up</Button>
                  </div>
                )
                : compact ? <p className="truncate px-4 py-2.5 text-xs text-muted-foreground sm:px-5">{about ?? widthLabel(item.width)}</p>
                : null}
              {live && (
                <div inert={!claimed} aria-hidden={!claimed || undefined} data-testid="dashboard-editor-preview"
                  className={claimed ? 'flex min-w-0 flex-1 flex-col [&>*]:flex-1' : 'peer pointer-events-none max-h-80 overflow-hidden p-4 select-none empty:hidden sm:px-5'}>{preview}</div>
              )}
              {live && !claimed && <p className="hidden items-center gap-2 px-4 py-3 text-sm text-muted-foreground peer-empty:flex sm:px-5"><EyeOff className="size-4 shrink-0" aria-hidden />Hidden while it has nothing to show.</p>}
            </div>
          </WidgetEditContext.Provider>
        </div>
      )}
    </li>
  )
}

/** The compact card's title row: the same handle and controls as a card's. */
function TileHeader({ icon, handle, controls, title }: { icon: ReactNode; handle: ReactNode; controls: ReactNode; title: string }) {
  return (
    <div className="flex min-h-12 min-w-0 items-center gap-2.5 border-b px-4 py-2 sm:px-5">
      {handle}
      {icon}
      <p className="min-w-0 flex-1 truncate text-sm font-semibold" title={title} data-tile-title="" data-testid="dashboard-editor-tile-title">{title}</p>
      {controls}
    </div>
  )
}

/** The width as a little bar of the 12 columns: what share of the row the widget takes. */
export function WidthBar({ width, className }: { width: number; className?: string }) {
  return (
    <span className={cn('flex h-2.5 w-7 shrink-0 gap-px overflow-hidden rounded-[3px]', className)} aria-hidden>
      <span className="h-full rounded-[2px] bg-current" style={{ width: `${(width / GRID_COLUMNS) * 100}%` }} />
      <span className="h-full flex-1 rounded-[2px] bg-current opacity-20" />
    </span>
  )
}

/** The width control: the share of the row as a bar and a fraction; the menu offers every width. */
function WidthMenu({ width, title, onWidth }: { width: number; title: string; onWidth: (w: number) => void }) {
  const short = WIDTHS.find((w) => w.width === width)?.short ?? `${width}/12`
  return (
    <DropdownMenu>
      <Tip label={`Width: ${widthLabel(width).toLowerCase()} of the row`}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" aria-label={`Width of ${title}: ${widthLabel(width)}`} data-testid="dashboard-editor-width">
            <WidthBar width={width} className="@max-[20rem]:hidden" />{short}
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Width on a desktop</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(width)} onValueChange={(v) => onWidth(Number(v))}>
          {WIDTHS.map((w) => (
            <DropdownMenuRadioItem key={w.width} value={String(w.width)} data-testid={`dashboard-editor-width-${w.width}`} className="gap-3">
              <WidthBar width={w.width} className="w-10 text-primary" />{w.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
