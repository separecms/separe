// 2026-12-10: the minimized assistant. A floating pill the person can move anywhere (lib/floating.ts: drag, arrow keys,
// double-click on the grip or Home puts it back) that never covers the editor's bottom bar; it opens the chat again,
// docks it further (into the editor's bottom bar next to Publish, else onto the top bar's Ask button) or closes it.
// 2026-12-11: while dragged, the two snap places (bottom-left, bottom-right) show as outlines; the one it would snap to
// is highlighted.
// useRunEnds feeds the store the panel's runs: `running` for the buttons outside the panel, and one unread reply for each
// run that ends (an answer, an error, a call held for the person, a stopped run) while the chat is not in view.
import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { GripVertical, PanelBottomClose, PanelTopClose, X } from 'lucide-react'
import { assistantDockStore, assistantLabel, assistantStore, chatInView } from '@/lib/assistant'
import { floatingSide, useFloating } from '@/lib/floating'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { AssistantIcon, CountBadge } from './AssistantDock'

export function useRunEnds(streaming: boolean) {
  const was = useRef(streaming)
  useEffect(() => {
    const ended = was.current && !streaming
    was.current = streaming
    assistantStore.set((s) => {
      const unread = ended && !chatInView(s) ? s.unread + 1 : s.unread
      return s.running === streaming && unread === s.unread ? s : { ...s, running: streaming, unread }
    })
  }, [streaming])
  useEffect(() => () => assistantStore.set((s) => (s.running ? { ...s, running: false } : s)), [])
}

/** Where the pill's place is kept in this browser; its side is where the chat window opens. */
const PILL_KEY = 'assistant.pill'
export const assistantSide = () => floatingSide(PILL_KEY)

const ICON_BUTTON = 'flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

export function AssistantPill({ name, title, onRestore, onClose }: { name: string; title: string; onRestore: () => void; onClose: () => void }) {
  const s = assistantStore.use()
  const bars = assistantDockStore.use()
  const f = useFloating({ storageKey: PILL_KEY, avoid: bars, label: name })
  const hint = useId()
  const inBar = bars.length > 0
  const dock = () => {
    assistantStore.set((x) => ({ ...x, docked: true }))
    // Focus follows the assistant to its docked button.
    setTimeout(() => [...document.querySelectorAll<HTMLElement>('[data-assistant-target]')].find((e) => e.offsetParent !== null)?.focus(), 0)
  }
  // In a portal of its own, so it sits above the sheet while that slides out, and below a dialog opened later.
  return createPortal(
    <>
    {f.targets.map((t) => (
      <div key={t.snap} aria-hidden data-testid="assistant-snap" data-snap={t.snap} data-near={f.near === t.snap || undefined}
        style={{ right: t.right, bottom: t.bottom, width: t.width, height: t.height }}
        className={cn('pointer-events-none fixed z-50 rounded-full border-2 border-dashed transition-colors duration-150 motion-reduce:transition-none', f.near === t.snap ? 'border-brand bg-brand/10' : 'border-muted-foreground/30 bg-muted/20')} />
    ))}
    <div ref={f.ref} role="group" aria-label={`${name}, minimized`} style={f.style} data-testid="assistant-minimized" data-moved={f.moved || undefined} {...f.handlers}
      className={cn('fixed z-50 flex touch-none items-center rounded-full border bg-background shadow-lg select-none', f.dragging && 'cursor-grabbing shadow-xl')}>
      <span className={cn('flex h-9 w-5 shrink-0 items-center justify-end text-muted-foreground/70', f.dragging ? 'cursor-grabbing' : 'cursor-grab')} onDoubleClick={f.reset}
        title="Drag to move. Double-click to put it back." aria-hidden data-testid="assistant-grip">
        <GripVertical className="size-3.5" />
      </span>
      <button type="button" onClick={onRestore} aria-describedby={hint} data-assistant-target
        className="flex min-w-0 items-center gap-2 rounded-full py-2 pr-2 pl-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={assistantLabel(`Open ${name}${title ? `: ${title}` : ''}`, s.unread, s.running)}>
        <AssistantIcon running={s.running} className="size-4 shrink-0" />
        <span className="max-w-36 truncate sm:max-w-56">{title || name}</span>
        <CountBadge count={s.unread} className="static ring-0" />
      </button>
      <Tooltip><TooltipTrigger asChild>
        <button type="button" onClick={dock} className={ICON_BUTTON} aria-label={inBar ? 'Dock in the bottom bar' : 'Dock in the top bar'} data-testid="assistant-dock">
          {inBar ? <PanelBottomClose className="size-3.5" /> : <PanelTopClose className="size-3.5" />}
        </button>
      </TooltipTrigger><TooltipContent>{inBar ? 'Dock in the bottom bar' : 'Dock in the top bar'}</TooltipContent></Tooltip>
      <button type="button" onClick={onClose} className={cn(ICON_BUTTON, 'mr-1')} aria-label="Close the assistant"><X className="size-3.5" /></button>
      <span id={hint} className="sr-only">Arrow keys move it, Shift for larger steps, Home puts it back.</span>
      <span className="sr-only" aria-live="polite">{f.announce}</span>
    </div>
    </>,
    document.body,
  )
}
