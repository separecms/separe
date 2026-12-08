// 0.54 (P, TES-447): the home of a document-mode type (`editor.mode: "document"`) in the desk, Notion style. A sidebar
// with the type's pages (its page tree, or a flat list for types without `tree`) and "New page"; the main area shows
// the open page (the ordinary editor) or the type's database (views). The desk (Desk.tsx) mounts this instead of the
// type's document list and editor when the list is the type's plain, unfiltered list, and collapses the structure panes
// while it is open ("‹ Content" in the sidebar header brings them back).
// From 1024 px the sidebar sits on the left: resizable (drag or ←/→ on its edge, double-click resets; 220–480 px,
// remembered per type) and hidden with ⌘\ / Ctrl+\, the header buttons or the command palette (remembered per type);
// hidden, the page or database takes the full width and a "Pages" button brings it back. Below 1024 px it opens as a
// sheet from the same "Pages" button (and ⌘\).
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { ChevronLeft, Database as DatabaseIcon, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useMediaQuery, useStoredState } from '@/lib/hooks'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { pagesSidebarStore } from '@/lib/pagesSidebar'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Kbd, modKey } from '@/components/app/common'
import { structureIcon } from '@/components/structure/icons'
import { DeskNavCtx, type DeskCrumb, type DeskNav } from '@/components/structure/nav'
import { DeskEditorCtx, type DeskEditorControl } from '@/components/structure/paneControls'
import { ResizeHandle } from '@/components/structure/ResizeHandle'
import { useTreeTrail } from '@/components/tree/EditorTree'
import { usePageIcons } from './api'
import { Database } from './Database'
import { FlatPages } from './FlatPages'
import { SIDEBAR, clampSidebar, isSidebarShortcut, sidebarKeys } from './layout'

const PageTree = lazy(() => import('@/screens/tree/PageTree').then((m) => ({ default: m.PageTree })))
const SHORTCUT = `${modKey === '⌘' ? '⌘' : 'Ctrl+'}\\`

export interface PagesPane {
  title: string
  icon?: string
  /** The desk path of a page, and of the type's home (the database). */
  hrefFor: (id: string) => string
  listHref: string
  backHref?: string
  crumbs: DeskCrumb[]
}

export function PagesHome({ typeDef, selected, pane, nav, page }: { typeDef: TypeDef; selected?: string; pane: PagesPane; nav: DeskNav; /** The open page's editor (the desk builds it). */ page?: ReactNode }) {
  const p = useProject()
  const wide = useMediaQuery('(min-width: 1024px)')
  const keys = sidebarKeys(p.pid, typeDef.name)
  const [hidden, setHidden] = useStoredState<boolean>(keys.hidden, false)
  const [storedWidth, setWidth] = useStoredState<number>(keys.width, SIDEBAR.default)
  const width = clampSidebar(storedWidth)
  const [resizing, setResizing] = useState(false)
  const [sheet, setSheet] = useState(false)
  const { pathname, search } = useLocation()
  useEffect(() => setSheet(false), [pathname, search])
  const title = pane.title || typeDef.title || typeDef.name
  const Icon = pane.icon ? structureIcon(pane.icon, typeIcon(typeDef)) : typeIcon(typeDef)
  const home = !selected
  const shown = wide && !hidden

  // ⌘\ / Ctrl+\ and the command palette toggle the sidebar (its sheet on phones).
  const toggle = useCallback(() => { if (wide) setHidden((h) => !h); else setSheet((o) => !o) }, [wide]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (isSidebarShortcut(e)) { e.preventDefault(); toggle() } }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [toggle])
  useEffect(() => { pagesSidebarStore.set({ hidden: wide ? hidden : !sheet, toggle }) }, [wide, hidden, sheet, toggle])
  useEffect(() => () => pagesSidebarStore.set(null), [])

  // The sidebar sits next to the editor: the desk gives the editor that much more room (older panes collapse first).
  const outer = useContext(DeskEditorCtx)
  const [inner, setInner] = useState(0)
  const sidebarW = shown && selected ? width : 0
  useEffect(() => {
    if (!outer) return
    outer.setExtra(sidebarW + inner)
    return () => outer.setExtra(0)
  }, [outer?.setExtra, sidebarW, inner]) // eslint-disable-line react-hooks/exhaustive-deps

  const lead = <SidebarToggle wide={wide} hidden={hidden} onToggle={toggle} />
  // The editor's header leads with the sidebar toggle (instead of the desk's "show the pane": "‹ Content" does that).
  const editorCtx = useMemo<DeskEditorControl>(() => ({ setExtra: outer ? setInner : () => {}, lead }), [outer, wide, hidden, toggle]) // eslint-disable-line react-hooks/exhaustive-deps
  // "‹ Content": back to the structure panes the desk collapsed for this home (expands them, or goes there when only
  // this column fits).
  const prev = wide ? outer?.previous : undefined
  const backClass = '-ml-1.5 h-7 shrink-0 gap-0.5 px-1 text-muted-foreground hover:text-foreground'
  const back = prev && (
    <Tooltip><TooltipTrigger asChild>
      {prev.show
        ? <Button variant="ghost" size="xs" className={backClass} onClick={prev.show} data-testid="pages-back"><ChevronLeft />{prev.title}</Button>
        : <Button variant="ghost" size="xs" className={backClass} asChild data-testid="pages-back"><Link to={prev.href}><ChevronLeft />{prev.title}</Link></Button>}
    </TooltipTrigger><TooltipContent>Back to {prev.title}</TooltipContent></Tooltip>
  )

  const sidebar = (
    <PagesSidebar typeDef={typeDef} selected={selected} pane={pane} title={title} home={home} Icon={Icon} back={back}
      onCollapse={wide ? () => setHidden(true) : () => setSheet(false)} closes={!wide} onCreated={() => setSheet(false)} />
  )
  const main = selected
    ? <DeskEditorCtx.Provider value={editorCtx}><PageNav typeDef={typeDef} id={selected} nav={nav}>{page}</PageNav></DeskEditorCtx.Provider>
    : <Database typeDef={typeDef} title={title} icon={pane.icon} crumbs={pane.crumbs} hrefFor={pane.hrefFor} lead={lead} />

  return (
    <div className="flex h-full min-w-0" data-testid="pages-home" data-type={typeDef.name} data-sidebar={wide ? (hidden ? 'hidden' : 'shown') : 'sheet'}>
      {shown && (
        <aside style={{ width }} className={cn('relative h-full shrink-0 border-r bg-muted/20', !resizing && 'transition-[width] duration-150 ease-out motion-reduce:transition-none')}
          aria-label={`${title} pages`} data-testid="pages-sidebar">
          {sidebar}
          <ResizeHandle label="the page sidebar" value={width} limits={[SIDEBAR.min, SIDEBAR.max]} reset={SIDEBAR.default} onResizing={setResizing} onChange={setWidth} testId="pages-sidebar-resize" />
        </aside>
      )}
      <div className="h-full min-w-0 flex-1 overflow-clip" data-testid="pages-main">{main}</div>
      {!wide && (
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent side="left" showCloseButton={false} className="w-[min(20rem,calc(100vw-3rem))] gap-0 p-0" data-testid="pages-sheet">
            <SheetHeader className="sr-only"><SheetTitle>{title}</SheetTitle><SheetDescription>The pages of {title}</SheetDescription></SheetHeader>
            {sidebar}
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}

/** In the page and database headers: hide the sidebar, bring it back ("Pages"), or open its sheet on phones. */
function SidebarToggle({ wide, hidden, onToggle }: { wide: boolean; hidden: boolean; onToggle: () => void }) {
  if (wide && !hidden) {
    return (
      <Tooltip><TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="-ml-1 shrink-0 text-muted-foreground" aria-label="Hide the page sidebar" aria-keyshortcuts="Meta+\ Control+\" onClick={onToggle} data-testid="pages-sidebar-toggle"><PanelLeftClose /></Button>
      </TooltipTrigger><TooltipContent>Hide pages <Kbd className="ml-1">{SHORTCUT}</Kbd></TooltipContent></Tooltip>
    )
  }
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button variant="ghost" size="sm" className="-ml-1 h-8 shrink-0 gap-1.5 px-2 text-muted-foreground hover:text-foreground" aria-label={wide ? 'Show the page sidebar' : 'Pages'} aria-keyshortcuts="Meta+\ Control+\"
        onClick={onToggle} data-testid={wide ? 'pages-sidebar-show' : 'pages-sidebar-open'}>
        {wide ? <PanelLeftOpen /> : <PanelsTopLeft />}<span className="max-[380px]:sr-only">Pages</span>
      </Button>
    </TooltipTrigger><TooltipContent>Show pages <Kbd className="ml-1">{SHORTCUT}</Kbd></TooltipContent></Tooltip>
  )
}

function PagesSidebar({ typeDef, selected, pane, title, home, Icon, back, onCollapse, closes, onCreated }: {
  typeDef: TypeDef; selected?: string; pane: PagesPane; title: string; home: boolean; Icon: ReturnType<typeof typeIcon>
  /** "‹ Content" (desktop, while the desk's structure panes are collapsed). */ back?: ReactNode
  /** Hide the sidebar (desktop) or close its sheet (`closes`, phones). */
  onCollapse: () => void; closes?: boolean; onCreated: () => void
}) {
  const top = (
    <div className="px-1.5 pb-1">
      <Link to={pane.listHref} aria-current={home ? 'page' : undefined} data-testid="pages-database-link"
        className={cn('flex h-8 items-center gap-2 rounded-md px-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60', home ? 'bg-accent font-medium' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground')}>
        <DatabaseIcon className="size-4 shrink-0" /><span className="truncate">All pages</span>
      </Link>
    </div>
  )
  const collapse = closes
    ? <Button variant="ghost" size="icon-sm" className="-mr-1 shrink-0 text-muted-foreground" aria-label="Close" onClick={onCollapse} data-testid="pages-sheet-close"><X /></Button>
    : <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" className="-mr-1 shrink-0 text-muted-foreground" aria-label="Hide the page sidebar" aria-keyshortcuts="Meta+\ Control+\" onClick={onCollapse} data-testid="pages-sidebar-hide"><PanelLeftClose /></Button></TooltipTrigger><TooltipContent>Hide pages <Kbd className="ml-1">{SHORTCUT}</Kbd></TooltipContent></Tooltip>
  return typeDef.tree
    ? (
      <Suspense fallback={<div className="space-y-1.5 p-3">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-6" />)}</div>}>
        <PageTree typeDef={typeDef} selected={selected} variant="notion" top={top} actions={collapse} back={back} onCreated={onCreated}
          pane={{ title, icon: pane.icon, hrefFor: pane.hrefFor, listHref: pane.listHref, backHref: pane.backHref }} />
      </Suspense>
    )
    : <FlatPages typeDef={typeDef} selected={selected} pane={pane} title={title} Icon={Icon} top={top} after={collapse} back={back} onCreated={onCreated} />
}

/** The editor's desk links, with the page icons of its trail (the ancestors' emoji). */
function PageNav({ typeDef, id, nav, children }: { typeDef: TypeDef; id: string; nav: DeskNav; children: ReactNode }) {
  const p = useProject()
  const trail = useTreeTrail(typeDef, id, typeDef.i18n === 'document' ? null : undefined)
  const icons = usePageIcons(p, typeDef, trail.ancestors.map((a) => a.id), trail.q.stamp)
  const value = useMemo<DeskNav>(() => ({ ...nav, pageIcon: (pid) => { const e = icons.get(pid); return e ? emojiIcon(e) : null } }), [nav, icons])
  return <DeskNavCtx.Provider value={value}>{children}</DeskNavCtx.Provider>
}

const emojiIcons = new Map<string, React.ComponentType<{ className?: string }>>()
/** An emoji as an icon component (cached per emoji, so the crumbs keep stable components). */
function emojiIcon(e: string) {
  let c = emojiIcons.get(e)
  if (!c) {
    c = ({ className }: { className?: string }) => <span aria-hidden className={cn('inline-flex items-center justify-center text-[12px] leading-none', className)}>{e}</span>
    emojiIcons.set(e, c)
  }
  return c
}
