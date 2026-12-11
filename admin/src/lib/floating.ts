// 2026-12-10: a floating element the person can move (the minimized assistant). Anchored to the bottom-right corner of
// the viewport, so a resize keeps its distance to that corner; clamped to the viewport; never over the elements it must
// avoid (the editor's bottom bar with Publish), measured rather than assumed. Pointer drag (mouse, touch, pen) from
// anywhere on the element: a press that does not move still clicks the button under it. Arrow keys move it while focus is
// inside (Shift: larger steps), Home or a double-click on the grip puts it back; each move is announced. The position
// the person chose is kept per browser; where it shows can differ while something is in the way.
// 2026-12-11: two snap places, the bottom-left and bottom-right corners. While it is dragged both show as outlines; let go
// near one and it snaps there and stays in that corner when the window changes size. Anywhere else it stays where it
// was let go. The side it is on (left or right half) tells the chat which corner to open in (floatingSide).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { storage, useStoredState } from './hooks'

/** Distances from the right and bottom edges of the viewport, in CSS pixels. */
export interface Corner { right: number; bottom: number }
/** A snap place: the bottom corner of that side. */
export type Snap = 'left' | 'right'
/** The kept position: a corner, or a free place. */
export interface Placement extends Corner { snap?: Snap }
interface Size { w: number; h: number }
const SNAPS: Snap[] = ['left', 'right']
/** Let go closer than this to a snap place, and it snaps. */
const SNAP_RADIUS = 96

/** The wanted corner of a snap place, before anything in the way moves it. */
export function snapCorner(snap: Snap, size: Size, view: Size, margin: number): Corner {
  return snap === 'right' ? { right: margin, bottom: margin } : { right: view.w - size.w - margin, bottom: margin }
}

/** The side a floating element kept under `storageKey` is on: its snap place, or the half of the window it is in. */
export function floatingSide(storageKey: string): Snap {
  const p = storage.get<Placement | null>(storageKey, null)
  if (!p) return 'right'
  return p.snap ?? (p.right > window.innerWidth / 2 ? 'left' : 'right')
}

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

function measure(node: HTMLElement | null) {
  return { size: node ? { w: node.offsetWidth, h: node.offsetHeight } : { w: 0, h: 0 }, view: { w: document.documentElement.clientWidth, h: window.innerHeight } }
}

/** A snap place as it shows while dragging: where, and the element's size. */
export interface SnapTarget extends Corner { snap: Snap; width: number; height: number }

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
  const [want, setWant] = useStoredState<Placement | null>(storageKey, null)
  const [pos, setPos] = useState<Corner>(want ?? home)
  const [dragging, setDragging] = useState(false)
  /** While dragging: the snap places as they would show, and the one it would snap to if let go now. */
  const [targets, setTargets] = useState<SnapTarget[]>([])
  const [near, setNear] = useState<Snap | null>(null)
  const [announce, setAnnounce] = useState('')
  const el = useRef<HTMLElement | null>(null)
  const dragged = useRef(false)
  const avoidRef = useRef(avoid)
  avoidRef.current = avoid

  const place = useCallback((w: Placement): Corner => {
    const { size, view } = measure(el.current)
    const corner = w.snap ? snapCorner(w.snap, size, view, margin) : w
    return placeFloating(corner, size, view, avoidRef.current.filter((a) => a.isConnected).map((a) => a.getBoundingClientRect()))
  }, [margin])
  const wantRef = useRef(want)
  wantRef.current = want
  const layout = useCallback(() => {
    if (dragging) return
    const next = place(wantRef.current ?? { right: margin, bottom: margin, snap: 'right' })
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
  const reset = () => { setWant(null); setPos(place({ ...home, snap: 'right' })); setAnnounce(`${label} is back in its place.`) }
  /** The bottom-right corner is the default place, kept as no choice at all. */
  const snapTo = (snap: Snap) => {
    setWant(snap === 'right' ? null : { ...home, snap })
    setPos(place({ ...home, snap }))
    setAnnounce(`${label} snapped to the bottom-${snap} corner.`)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    dragged.current = false
    const node = e.currentTarget
    const sx = e.clientX
    const sy = e.clientY
    const start = pos
    let last = start
    let spots: SnapTarget[] = []
    let close: Snap | null = null
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx
      const dy = ev.clientY - sy
      if (!dragged.current) {
        if (Math.hypot(dx, dy) < DRAG_START) return
        dragged.current = true
        setDragging(true)
        spots = SNAPS.map((snap) => ({ snap, width: node.offsetWidth, height: node.offsetHeight, ...place({ right: 0, bottom: 0, snap }) }))
        setTargets(spots)
        try { node.setPointerCapture(ev.pointerId) } catch { /* the pointer is gone */ }
      }
      last = place({ right: start.right - dx, bottom: start.bottom - dy })
      setPos(last)
      const hit = spots.find((t) => Math.hypot(t.right - last.right, t.bottom - last.bottom) < SNAP_RADIUS)
      close = hit?.snap ?? null
      setNear(close)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (dragged.current) {
        setDragging(false); setTargets([]); setNear(null)
        if (close) snapTo(close)
        else { setWant(last); say(last) }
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
    /** While dragging: the snap places (position: fixed, the element's size) and the one it would snap to now. */
    targets,
    near,
    /** Whether the person moved it from the default place. */
    moved: want !== null,
    reset,
    /** Text for a polite live region. */
    announce,
    handlers: { onPointerDown, onClickCapture, onKeyDown },
  }
}
