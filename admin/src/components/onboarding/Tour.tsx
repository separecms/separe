// TES-778: the one tour engine. It runs the steps of lib/welcome.ts TOUR_STEPS whose `data-tour` anchor is on screen
// (others are left out), highlights the anchor with a ring and dims the rest, and explains it in a popover next to it.
// Keyboard: → and ← (or Next and Back), Esc ends it; the focus stays in the popover and goes back to the page at the
// end. The ring follows the anchor (scrolling, a sidebar that collapses); motion only without prefers-reduced-motion.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { TOUR_STEPS, resolveTour } from '@/lib/welcome'
import { useWelcomeUpdate, welcomeStore } from '@/lib/welcome-state'

/** The first visible element with this `data-tour` value (a hidden copy, such as the phone sheet's, does not count). */
export function findAnchor(anchor: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(anchor)}"]`)) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el
  }
  return null
}

interface Box { top: number; left: number; width: number; height: number }
const same = (a: Box | null, b: Box) => !!a && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height

export default function Tour() {
  const steps = useMemo(() => resolveTour(TOUR_STEPS, (a) => !!findAnchor(a)), [])
  const [i, setI] = useState(0)
  const [box, setBox] = useState<Box | null>(null)
  const seen = useRef(new Set<string>())
  const next = useRef<HTMLButtonElement>(null)
  const save = useWelcomeUpdate()
  const step = steps[i]

  const end = (status: 'done' | 'skipped') => {
    save.mutate({ tour: status, seen: [...seen.current] })
    welcomeStore.set({ dialog: null, tour: false })
  }

  useEffect(() => {
    if (steps.length) return
    toast('The tour needs a wider window', { description: 'Open it again from Help on a window at least 1024 px wide.' })
    welcomeStore.set({ dialog: null, tour: false })
  }, [steps.length])

  // The ring follows its anchor every frame while the tour runs (a scroll, a collapsing sidebar, a re-render).
  useEffect(() => {
    if (!step) return
    seen.current.add(step.id)
    let raf = 0
    const tick = () => {
      const el = findAnchor(step.anchor)
      if (el) {
        const r = el.getBoundingClientRect()
        const b = { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }
        setBox((prev) => (same(prev, b) ? prev : b))
      }
      raf = requestAnimationFrame(tick)
    }
    findAnchor(step.anchor)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    tick()
    return () => cancelAnimationFrame(raf)
  }, [step?.anchor, step?.id])

  if (!step || !box) return null
  const last = i === steps.length - 1
  const forward = () => (last ? end('done') : setI(i + 1))
  const back = () => setI(Math.max(0, i - 1))
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); forward() }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); back() }
  }
  // Sidebar entries get the popover on their right; the top bar's controls below them.
  const side = box.left < 320 && box.top > 56 ? 'right' : 'bottom'
  const pad = 4
  const r = { top: box.top - pad, left: box.left - pad, right: box.left + box.width + pad, bottom: box.top + box.height + pad }
  // The dim layer: the whole window but the step's control, a hole cut with an even-odd polygon. (A ring with a huge
  // box-shadow was not painted reliably once the popover's animation ended.)
  const hole = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${r.left}px ${r.top}px, ${r.left}px ${r.bottom}px, ${r.right}px ${r.bottom}px, ${r.right}px ${r.top}px, ${r.left}px ${r.top}px)`
  return (
    <Popover open modal onOpenChange={(o) => { if (!o) end('skipped') }}>
      <div aria-hidden data-testid="tour-dim" className="pointer-events-none fixed inset-0 z-50 bg-black/30 dark:bg-black/60" style={{ clipPath: hole }} />
      <PopoverAnchor asChild>
        <div aria-hidden data-testid="tour-ring" data-anchor={step.anchor}
          className="pointer-events-none fixed z-50 rounded-lg outline-2 outline-offset-2 outline-brand motion-safe:transition-[top,left,width,height] motion-safe:duration-200"
          style={{ top: r.top, left: r.left, width: r.right - r.left, height: r.bottom - r.top }} />
      </PopoverAnchor>
      <PopoverContent side={side} align="start" sideOffset={12} collisionPadding={12} updatePositionStrategy="always"
        className="w-80 gap-3" aria-labelledby="tour-title" aria-describedby="tour-body" data-testid="tour-step" data-step={step.id}
        onOpenAutoFocus={(e) => { e.preventDefault(); next.current?.focus() }}
        onCloseAutoFocus={(e) => { e.preventDefault(); document.getElementById('main')?.focus({ preventScroll: true }) }}
        onInteractOutside={(e) => e.preventDefault()} onKeyDown={onKeyDown}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground tabular-nums" data-testid="tour-progress">Step {i + 1} of {steps.length}</span>
          <Button variant="ghost" size="sm" className="-my-1 -mr-2 h-7 px-2 text-muted-foreground" onClick={() => end('skipped')} data-testid="tour-skip">Skip tour</Button>
        </div>
        <div aria-live="polite" className="space-y-1">
          <h2 id="tour-title" className="text-base font-semibold">{step.title}</h2>
          <p id="tour-body" className="text-sm text-muted-foreground">{step.body}</p>
        </div>
        <div className="flex items-center justify-between gap-2">
          <Button variant="outline" size="sm" onClick={back} disabled={i === 0} data-testid="tour-back"><ArrowLeft />Back</Button>
          <Button ref={next} size="sm" onClick={forward} data-testid="tour-next">{last ? 'Done' : 'Next'}{!last && <ArrowRight />}</Button>
        </div>
        <p className="text-[11px] text-muted-foreground">← and → move, Esc ends the tour.</p>
      </PopoverContent>
    </Popover>
  )
}
