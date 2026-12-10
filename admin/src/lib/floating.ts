// 2026-12-10: a floating element the person can move (the minimized assistant). Anchored to the bottom-right corner of
// the viewport, so a resize keeps its distance to that corner; clamped to the viewport; never over the elements it must
// avoid (the editor's bottom bar with Publish), measured rather than assumed. Pointer drag (mouse, touch, pen) from
// anywhere on the element: a press that does not move still clicks the button under it. Arrow keys move it while focus is
// inside (Shift: larger steps), Home or a double-click on the grip puts it back; each move is announced. The position
// the person chose is kept per browser; where it shows can differ while something is in the way.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useStoredState } from './hooks'

/** Distances from the right and bottom edges of the viewport, in CSS pixels. */
export interface Corner { right: number; bottom: number }
interface Size { w: number; h: number }

/** The closest a floating element sits to the edge of the viewport, and the room it keeps around what it avoids. */
const EDGE = 8
const GAP = 8
/** A press that moves less than this is a click. */
const DRAG_START = 4

/** Where the element goes: the wanted corner, inside the viewport and off every rectangle to avoid (above it when that
 *  fits, else below). Pure, so it is the same for the first paint, a drag, a key press and a resize. */
export function placeFloating(want: Corner, size: Size, view: Size, avoid: DOMRect[]): Corner {
  const clampR = (r: number) => Math.round(Math.min(Math.max(EDGE, r), Math.max(EDGE, view.w - size.w - EDGE)))
  const clampB = (b: number) => Math.round(Math.min(Math.max(EDGE, b), Math.max(EDGE, view.h - size.h - EDGE)))
  const right = clampR(want.right)
  let bottom = clampB(want.bottom)
  for (const a of [...avoid].sort((x, y) => y.top - x.top)) {
    if (!a.width || !a.height) continue
    const left = view.w - right - size.w
    const top = view.h - bottom - size.h
    const overlaps = left < a.right + GAP && left + size.w > a.left - GAP && top < a.bottom + GAP && top + size.h > a.top - GAP
    if (!overlaps) continue
    const above = view.h - a.top + GAP
    bottom = view.h - above - size.h >= EDGE ? Math.round(above) : clampB(view.h - a.bottom - GAP - size.h)
  }
  return { right, bottom }
}

export function useFloating({ storageKey, avoid, margin = 16, label }: {
  /** Where the chosen position is kept in this browser (lib/hooks storage). */
  storageKey: string
  /** The elements it must never cover. */
  avoid: readonly HTMLElement[]
  /** The default distance to the bottom-right corner. */
  margin?: number
  /** What the element is, for the announcement ("Assistant moved …"). */
  label: string
}) {
  const home: Corner = { right: margin, bottom: margin }
  const [want, setWant] = useStoredState<Corner | null>(storageKey, null)
  const [pos, setPos] = useState<Corner>(want ?? home)
  const [dragging, setDragging] = useState(false)
  const [announce, setAnnounce] = useState('')
  const el = useRef<HTMLElement | null>(null)
  const dragged = useRef(false)
  const avoidRef = useRef(avoid)
  avoidRef.current = avoid

  const place = useCallback((w: Corner): Corner => {
    const node = el.current
    const size = node ? { w: node.offsetWidth, h: node.offsetHeight } : { w: 0, h: 0 }
    return placeFloating(w, size, { w: document.documentElement.clientWidth, h: window.innerHeight }, avoidRef.current.filter((a) => a.isConnected).map((a) => a.getBoundingClientRect()))
  }, [])
  const wantRef = useRef(want)
  wantRef.current = want
  const layout = useCallback(() => {
    if (dragging) return
    const next = place(wantRef.current ?? { right: margin, bottom: margin })
    setPos((p) => (p.right === next.right && p.bottom === next.bottom ? p : next))
  }, [dragging, margin, place])

  useLayoutEffect(layout, [layout, want, avoid])
  useEffect(() => {
    window.addEventListener('resize', layout)
    const ro = new ResizeObserver(() => layout())
    if (el.current) ro.observe(el.current)
    for (const a of avoid) ro.observe(a)
    return () => { window.removeEventListener('resize', layout); ro.disconnect() }
  }, [layout, avoid])

  const say = (p: Corner) => setAnnounce(`${label} moved: ${p.right} pixels from the right edge, ${p.bottom} from the bottom.`)
  const commit = (w: Corner) => { const p = place(w); setWant(p); setPos(p); return p }
  const reset = () => { setWant(null); setPos(place(home)); setAnnounce(`${label} is back in its place.`) }

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    dragged.current = false
    const node = e.currentTarget
    const sx = e.clientX
    const sy = e.clientY
    const start = pos
    let last = start
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx
      const dy = ev.clientY - sy
      if (!dragged.current) {
        if (Math.hypot(dx, dy) < DRAG_START) return
        dragged.current = true
        setDragging(true)
        try { node.setPointerCapture(ev.pointerId) } catch { /* the pointer is gone */ }
      }
      last = place({ right: start.right - dx, bottom: start.bottom - dy })
      setPos(last)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (dragged.current) {
        setWant(last); setDragging(false); say(last)
        setTimeout(() => { dragged.current = false }, 0) // after the click this pointerup may cause
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  // The click that ends a drag is not a click on the button under the pointer.
  const onClickCapture = (e: ReactMouseEvent) => { if (dragged.current) { e.preventDefault(); e.stopPropagation() } }
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? 64 : 16
    const d = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key]
    if (d) { e.preventDefault(); say(commit({ right: pos.right + d[0], bottom: pos.bottom + d[1] })) }
    else if (e.key === 'Home') { e.preventDefault(); reset() }
  }

  return {
    /** Put on the floating element (position: fixed). */
    ref: (node: HTMLElement | null) => { el.current = node },
    style: { right: pos.right, bottom: pos.bottom },
    dragging,
    /** Whether the person moved it from the default place. */
    moved: want !== null,
    reset,
    /** Text for a polite live region. */
    announce,
    handlers: { onPointerDown, onClickCapture, onKeyDown },
  }
}
