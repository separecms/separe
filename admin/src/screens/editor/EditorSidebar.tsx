// The editor's sidebar (the article layout, or a form with sidebar panels; src/editor/layout.ts): docked at the right of
// the main column, resizable by its left edge (drag, or the arrow keys on the handle) and collapsible with the button in
// its header. Collapsed, a slim rail keeps the button to open it again and the main column gets the room. Open or
// collapsed and the width are remembered per browser. Until the person chooses, it docks only where the editor column
// has room for the text and the sidebar, and leaves the desk's panes as they are; else the rail stays. Show asks the
// desk for the room (it folds the panes left of the editor) and is remembered; where the desk cannot make it, the
// sidebar opens over the text as a sheet, never as a squeezed column. While a plugin panel or the comments are open, they take the right side and the sidebar
// waits as the rail.
import { useContext, useEffect, useId, useState, type ReactNode } from 'react'
import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { useMediaQuery } from '@/lib/hooks'
import { useChoice } from './FieldPanel'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DeskEditorCtx, useDeskEditorExtra } from '@/components/structure/paneControls'
import { useForm } from '@/fields/context'
import { pathSegments } from '@/lib/schema'
import { cn } from '@/lib/utils'

export const SIDEBAR_MIN = 280
export const SIDEBAR_MAX = 480
const SIDEBAR_DEFAULT = 328
/** The main column keeps at least this much next to a docked sidebar (a reading column and its margins). */
const MAIN_MIN = 600

export function EditorSidebar({ title, columnWidth, other, fields, formProps, className, children }: {
  /** The sidebar's heading (the type's title). */
  title: string
  /** The editor column's width: docked only when the text keeps its room. */
  columnWidth: number
  /** A plugin panel or the comments are open on the right. */
  other: boolean
  /** The fields in the sidebar: a jump to one opens it. */
  fields: Set<string>
  /** The form's own attributes and focus handlers (presence), on the part with the fields. */
  formProps?: React.HTMLAttributes<HTMLDivElement> & { 'data-read-only'?: boolean }
  className?: string
  children: ReactNode
}) {
  const id = useId()
  const f = useForm()
  // null until the person chooses: docked where it fits. true: shown on purpose, the desk makes room. false: hidden.
  const [choice, setChoice] = useChoice<boolean | null>('editor.sidebar.open', null)
  const [width, setWidth] = useChoice('editor.sidebar.width', SIDEBAR_DEFAULT)
  const w = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Number(width) || SIDEBAR_DEFAULT))
  const [sheet, setSheet] = useState(false)
  const wideScreen = useMediaQuery('(min-width: 1280px)')
  const canMakeRoom = !!useContext(DeskEditorCtx) && wideScreen
  const fits = columnWidth === 0 || columnWidth >= MAIN_MIN + w
  const makeRoom = choice === true && !other && canMakeRoom
  const docked = choice !== false && !other && (fits || makeRoom)
  // The desk gives the editor column the sidebar's room (it folds the panes left of it first).
  useDeskEditorExtra(makeRoom ? w : 0)
  const reveal = () => { if (!other && (fits || canMakeRoom)) setChoice(true); else setSheet(true) }
  // A jump to a field in the sidebar shows it.
  useEffect(() => {
    const top = f.focus ? String(pathSegments(f.focus.path)[0] ?? '') : ''
    if (top && fields.has(top) && !docked) reveal()
  }, [f.focus?.n]) // eslint-disable-line react-hooks/exhaustive-deps

  const show = reveal
  // TES-884: collapsed, the rail counts the errors of the fields it holds, so the tab's count is never a riddle.
  let errorCount = 0
  for (const [path, issues] of f.issueMap) if (fields.has(String(pathSegments(path)[0] ?? ''))) errorCount += issues.filter((i) => i.level === 'error').length
  // The part with fields is a form (jumps look for fields in it); the summary alone (All fields) is not.
  const formAttr = fields.size ? '' : undefined
  const label = `${title} sidebar`
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16
    if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(Math.min(SIDEBAR_MAX, w + step)) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(Math.max(SIDEBAR_MIN, w - step)) }
    else if (e.key === 'Home') { e.preventDefault(); setWidth(SIDEBAR_MIN) }
    else if (e.key === 'End') { e.preventDefault(); setWidth(SIDEBAR_MAX) }
  }
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const x0 = e.clientX, w0 = w
    const move = (ev: PointerEvent) => setWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w0 + (x0 - ev.clientX))))
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.removeProperty('cursor') }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  if (!docked) return (
    <>
      <div className="flex w-11 shrink-0 flex-col items-center border-l bg-background py-1.5" data-testid="editor-sidebar-rail">
        <Tooltip><TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="relative text-muted-foreground" aria-label={errorCount ? `Show sidebar: ${errorCount} error${errorCount === 1 ? '' : 's'}` : 'Show sidebar'} aria-expanded={false} aria-controls={`${id}-panel`} onClick={show} data-testid="editor-sidebar-toggle">
            <PanelRightOpen />
            {errorCount > 0 && <span aria-hidden className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-destructive text-[10px] text-white tabular-nums" data-testid="editor-sidebar-errors">{errorCount}</span>}
          </Button>
        </TooltipTrigger><TooltipContent side="left">{errorCount ? `Show sidebar · ${errorCount} error${errorCount === 1 ? '' : 's'}` : 'Show sidebar'}</TooltipContent></Tooltip>
      </div>
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent side="right" className="w-[22rem] max-w-[90vw] gap-0 p-0" data-testid="editor-sidebar" data-mode="sheet" data-editor-form={formAttr}>
          <SheetHeader className="border-b py-3"><SheetTitle className="text-sm">{title}</SheetTitle><SheetDescription className="sr-only">The document's summary and the fields kept beside the text.</SheetDescription></SheetHeader>
          <div id={`${id}-panel`} className={cn('min-h-0 flex-1 overflow-y-auto', className)} {...formProps}>{children}</div>
        </SheetContent>
      </Sheet>
    </>
  )
  return (
    <aside aria-label={label} id={`${id}-panel`} data-testid="editor-sidebar" data-mode="docked" data-editor-form={formAttr} style={{ width: w }}
      className="relative flex shrink-0 flex-col border-l bg-background">
      <div role="separator" aria-orientation="vertical" aria-label="Resize the sidebar" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX} aria-valuenow={w} tabIndex={0}
        onKeyDown={onKey} onPointerDown={onPointerDown} onDoubleClick={() => setWidth(SIDEBAR_DEFAULT)} data-testid="editor-sidebar-resize"
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/50 focus-visible:after:bg-ring" />
      <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-1.5 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
        <Tooltip><TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Hide sidebar" aria-expanded aria-controls={`${id}-panel`} onClick={() => setChoice(false)} data-testid="editor-sidebar-toggle">
            <PanelRightClose />
          </Button>
        </TooltipTrigger><TooltipContent side="left">Hide sidebar</TooltipContent></Tooltip>
      </div>
      <div className={cn('min-h-0 flex-1 overflow-y-auto', className)} {...formProps}>{children}</div>
    </aside>
  )
}
