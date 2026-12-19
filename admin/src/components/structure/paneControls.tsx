// TES-415: the desk's pane controls that live inside other components' headers. The desk provides the contexts; outside
// the desk (or at phone width) they render nothing, so the list, tree and editor headers stay usable anywhere.
import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** One open desk pane: collapse it to a strip. */
export interface DeskPaneControl { title: string; collapse: () => void }
export const DeskPaneCtx = createContext<DeskPaneControl | null>(null)

/** The editor column: the pane left of it, when it is collapsed (show it) or out of view (go back to it). */
export interface DeskEditorControl {
  previous?: { title: string; show?: () => void; href: string }
  /** A plugin panel docked next to the form needs this much more room (0 when it closes). */
  setExtra: (px: number) => void
  /** 0.54: a control the column's host puts first in the editor header instead (the pages sidebar toggle). */
  lead?: ReactNode
}
export const DeskEditorCtx = createContext<DeskEditorControl | null>(null)

/**
 * TES-793: the structure panes left of a type list fold into the breadcrumb. A crumb whose pane is
 * folded shows it on demand, and hides it again; `null` for a crumb with no folded pane (it stays a link). TES-803: the
 * list's own crumb opens the list wide.
 */
export interface DeskStructureControl {
  crumb: (href: string) => { open: boolean; toggle: () => void } | null
  /** TES-803: the link that opens the list of this crumb wide (the list beside the open document), else null. */
  wide: (href: string) => string | null
}
export const DeskStructureCtx = createContext<DeskStructureControl | null>(null)
export const useStructureCrumbs = () => useContext(DeskStructureCtx)

/** The collapse button at the end of a pane header (like the app sidebar's Collapse). */
export function PaneCollapseButton() {
  const pane = useContext(DeskPaneCtx)
  if (!pane) return null
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button variant="ghost" size="icon-sm" className="-mr-1 shrink-0 text-muted-foreground" aria-label={`Collapse ${pane.title}`} onClick={pane.collapse} data-pane-collapse="">
        <PanelLeftClose />
      </Button>
    </TooltipTrigger><TooltipContent>Collapse pane</TooltipContent></Tooltip>
  )
}

/** In the editor header: show the collapsed pane next to the editor, or go back to it when only the editor fits. */
export function DeskBackButton() {
  const ctx = useContext(DeskEditorCtx)
  if (ctx?.lead) return <>{ctx.lead}</>
  const prev = ctx?.previous
  if (!prev) return null
  const label = prev.show ? `Show ${prev.title}` : `Back to ${prev.title}`
  return (
    <Tooltip><TooltipTrigger asChild>
      {prev.show
        ? <Button variant="ghost" size="icon-sm" className="-ml-1 shrink-0" aria-label={label} onClick={prev.show} data-testid="desk-show-previous"><PanelLeftOpen /></Button>
        : <Button variant="ghost" size="icon-sm" className="-ml-1 shrink-0" aria-label={label} asChild data-testid="desk-show-previous"><Link to={prev.href}><ArrowLeft /></Link></Button>}
    </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>
  )
}

/**
 * A plugin side panel docked next to the form (xl and up), or the editor's sidebar, asks the desk for room while it is
 * open. Only a panel that asks sets it (0 sets nothing), so a closed panel does not take the room another one asked for.
 */
export function useDeskEditorExtra(px: number) {
  const setExtra = useContext(DeskEditorCtx)?.setExtra
  useEffect(() => {
    if (!setExtra || !px) return
    setExtra(px)
    return () => setExtra(0)
  }, [setExtra, px])
}
