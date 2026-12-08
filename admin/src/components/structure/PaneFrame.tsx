// TES-701: the pieces of a desk pane, shared by the Content desk (screens/desk/Desk.tsx) and the screens that have one
// pane next to the app navigation (Media's folders). A pane is a full-height column with a border on the right: its
// header (PaneHeader: the title, icon actions, Collapse), its body, a resize handle on the right edge, and a slim strip
// (PaneStrip) when it is collapsed. Its width is the desk's list width, so the pane keeps its place when you switch
// between Content and Media.
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, PanelLeftOpen, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useStoredState } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { PANE_STRIP } from '@/screens/desk/paneLayout'
import { DeskPaneCtx, PaneCollapseButton } from './paneControls'
import { ResizeHandle } from './ResizeHandle'
import { CountBadge } from './StructurePane'

/** The resize limits of a desk pane by kind. */
export const PANE_WIDTH_LIMITS = { list: [200, 420], documents: [260, 600] } as const

/** The desk's pane widths, remembered in the browser: `list` is also the width of a screen's single pane (Media). */
export function usePaneWidths() {
  return useStoredState<{ list: number; documents: number }>('desk.widths', { list: 264, documents: 340 })
}

/** The top of a pane: an optional back link (below lg), icon and title, the pane's icon actions, and Collapse. */
export function PaneHeader({ title, icon: Icon, backHref, children }: {
  title: ReactNode
  icon?: LucideIcon | null
  /** Phones: the way back to the parent pane. */
  backHref?: string
  /** Icon buttons before Collapse. */
  children?: ReactNode
}) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
      {backHref && <Button variant="ghost" size="icon-sm" asChild className="lg:hidden" aria-label="Back"><Link to={backHref}><ArrowLeft /></Link></Button>}
      {Icon && <Icon className="size-4 shrink-0 text-muted-foreground" />}
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
      {children}
      <PaneCollapseButton />
    </div>
  )
}

/** A collapsed pane: a slim strip with its vertical title; click or Enter expands it. */
export function PaneStrip({ title, icon: Icon, badge, onExpand }: { title: string; icon: LucideIcon; badge?: number; onExpand: () => void }) {
  return (
    <button type="button" onClick={onExpand} aria-label={`Expand ${title}`} title={`Expand ${title}`} data-pane-strip=""
      className="absolute inset-0 flex flex-col items-center bg-muted/30 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
      <span className="flex h-12 w-full shrink-0 items-center justify-center border-b"><PanelLeftOpen className="size-4" /></span>
      <span className="flex min-h-0 flex-col items-center gap-3 pt-3">
        <Icon className="size-4 shrink-0" />
        <span className="max-h-[60vh] truncate text-sm font-medium [writing-mode:vertical-rl]">{title}</span>
        {badge !== undefined && <CountBadge badge={{ count: badge, tone: 'default' }} />}
      </span>
    </button>
  )
}

export interface PaneFrameProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: string
  /** The strip's icon. */
  icon: LucideIcon
  badge?: number
  collapsed: boolean
  /** The open pane's width in px. */
  width: number
  /** Animate width changes (not on the first paint, not while resizing). */
  animate: boolean
  onExpand: () => void
  onCollapse: () => void
  /** Resizable: the handle on the right edge. */
  resize?: { limits: readonly [number, number]; onChange: (v: number) => void; onResizing: (on: boolean) => void }
  /** `aside` for a screen's own pane (a landmark), `div` for the desk's columns. */
  as?: 'div' | 'aside'
  ref?: Ref<HTMLElement>
  children: ReactNode
}

/**
 * One pane column: open at `width`, or a strip. The content stays mounted while collapsed (its search and scroll
 * survive); the header's Collapse button (PaneCollapseButton) reaches `onCollapse` through DeskPaneCtx.
 */
export function PaneFrame({ title, icon, badge, collapsed, width, animate, onExpand, onCollapse, resize, as: Tag = 'div', ref, className, style, children, ...rest }: PaneFrameProps) {
  return (
    <Tag {...rest} ref={ref as Ref<HTMLDivElement>} data-collapsed={collapsed || undefined}
      className={cn('relative h-full shrink-0 overflow-hidden border-r bg-background', animate && 'transition-[width] duration-200 ease-out motion-reduce:transition-none', className)}
      style={{ ...style, width: collapsed ? PANE_STRIP : width }}>
      {collapsed && <PaneStrip title={title} icon={icon} badge={badge} onExpand={onExpand} />}
      <div hidden={collapsed} className="h-full" style={{ width }}>
        <DeskPaneCtx.Provider value={{ title, collapse: onCollapse }}>{children}</DeskPaneCtx.Provider>
      </div>
      {!collapsed && resize && (
        <ResizeHandle label={title} value={width} limits={resize.limits} onResizing={resize.onResizing} onChange={resize.onChange} />
      )}
    </Tag>
  )
}

const readSession = (key: string) => { try { return sessionStorage.getItem(key) === 'true' } catch { return false } }
const writeSession = (key: string, on: boolean) => { try { if (on) sessionStorage.setItem(key, 'true'); else sessionStorage.removeItem(key) } catch { /* private mode */ } }

/**
 * A screen's one pane next to the app navigation (lg and up), built like the Content desk's root pane: the desk's list
 * width (resizable), a PaneHeader inside `children`, Collapse to a strip. Collapsed is kept for the tab session under
 * `storageKey`, like the desk's panes. Keyboard: collapsing focuses the strip, expanding the Collapse button.
 */
export function SidePane({ storageKey, title, icon, label, testId, children }: {
  storageKey: string
  title: string
  icon: LucideIcon
  /** The landmark's accessible name ("Media folders"). */
  label: string
  testId?: string
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = useState(() => readSession(storageKey))
  const [widths, setWidths] = usePaneWidths()
  const [resizing, setResizing] = useState(false)
  const [animate, setAnimate] = useState(false)
  useEffect(() => { const id = requestAnimationFrame(() => setAnimate(true)); return () => cancelAnimationFrame(id) }, [])
  const ref = useRef<HTMLElement>(null)
  const focusNext = useRef<'strip' | 'pane' | null>(null)
  useLayoutEffect(() => {
    const f = focusNext.current
    if (!f || !ref.current) return
    focusNext.current = null
    ref.current.querySelector<HTMLElement>(f === 'strip' ? '[data-pane-strip]' : '[data-pane-collapse]')?.focus()
  })
  const set = (on: boolean) => { focusNext.current = on ? 'strip' : 'pane'; writeSession(storageKey, on); setCollapsed(on) }
  const [min, max] = PANE_WIDTH_LIMITS.list
  const width = Math.min(max, Math.max(min, widths.list))
  return (
    <PaneFrame ref={ref} as="aside" aria-label={label} data-testid={testId} title={title} icon={icon} collapsed={collapsed} width={width} animate={animate && !resizing}
      onExpand={() => set(false)} onCollapse={() => set(true)}
      resize={{ limits: PANE_WIDTH_LIMITS.list, onResizing: setResizing, onChange: (v) => setWidths((x) => ({ ...x, list: v })) }}>
      {children}
    </PaneFrame>
  )
}
