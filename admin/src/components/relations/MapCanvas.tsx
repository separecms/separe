// TES-911: the relation map drawn on a canvas: points and lines, moved and zoomed with the mouse, the trackpad or the
// keyboard. Its own lazy chunk with the layout (d3-force). It knows points and lines, not documents: the screen says
// what they are and shows the selected one in words. The list form is the same data for a screen reader.
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import { useTheme } from '@/components/app/theme'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { layoutOf, type Layout, type MapLine, type MapPoint, type Placed } from './layout'

export interface MapHandle { /** Brings a point to the middle. */ show: (id: string) => void }
export interface MapCanvasProps {
  points: MapPoint[]
  lines: MapLine[]
  /** The point in the middle (the neighbourhood of one document). */
  centre?: string
  /** Few, large points with a name each (the map by type). */
  roomy?: boolean
  selected: string | null
  onSelect: (id: string | null) => void
  /** Enter or a double click on a point. */
  onOpen: (id: string) => void
  /** Accessible name of the map, and what is said about a point. */
  label: string
  describe: (id: string) => string
  ref?: Ref<MapHandle>
}

interface View { x: number; y: number; k: number }
const MIN = 0.05, MAX = 6
const FONT = "'Inter Variable', sans-serif"
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export default function MapCanvas({ points, lines, centre, roomy, selected, onSelect, onOpen, label, describe, ref }: MapCanvasProps) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const { resolved, look, contrast } = useTheme()
  const view = useRef<View>({ x: 0, y: 0, k: 1 })
  const size = useRef({ w: 0, h: 0 })
  const layout = useRef<Layout | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  /** The person moved the map: it is not fitted again while it settles. */
  const moved = useRef(false)
  const frame = useRef(0)
  const flight = useRef(0)

  const near = useMemo(() => {
    const m = new Map<string, Set<string>>()
    const add = (a: string, b: string) => { const s = m.get(a); if (s) s.add(b); else m.set(a, new Set([b])) }
    for (const l of lines) { add(l.from, l.to); add(l.to, l.from) }
    return m
  }, [lines])

  // ---------------------------------------------------------------- drawing
  const state = useRef({ selected, hover, near, lines, roomy, centre })
  state.current = { selected, hover, near, lines, roomy, centre }
  const colours = useRef<Inks | null>(null)
  const draw = useCallback(() => {
    frame.current = 0
    const c = canvas.current, l = layout.current
    if (!c || !l) return
    const ctx = c.getContext('2d')!
    colours.current ??= readInks()
    paint(ctx, l, view.current, size.current, colours.current, state.current)
  }, [])
  const redraw = useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(draw) }, [draw])
  // The theme's classes are on <html> after the provider's effect: read the inks in the next frame.
  useEffect(() => { colours.current = null; redraw() }, [resolved, look, contrast, redraw])
  useEffect(redraw, [selected, hover, near, redraw])
  useEffect(() => { void document.fonts?.ready.then(redraw) }, [redraw])
  useEffect(() => () => { cancelAnimationFrame(frame.current); cancelAnimationFrame(flight.current) }, [])

  // ---------------------------------------------------------------- moving the view
  const go = useCallback((to: View, animate = true) => {
    cancelAnimationFrame(flight.current)
    if (!animate || still()) { view.current = to; redraw(); return }
    const from = { ...view.current }, start = performance.now()
    const run = (now: number) => {
      const t = Math.min(1, (now - start) / 280), e = 1 - (1 - t) ** 3
      view.current = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k * (to.k / from.k) ** e }
      redraw()
      if (t < 1) flight.current = requestAnimationFrame(run)
    }
    flight.current = requestAnimationFrame(run)
  }, [redraw])
  const fitted = useCallback((): View => {
    const { w, h } = size.current, l = layout.current
    if (!l?.points.length || !w) return { x: w / 2, y: h / 2, k: 1 }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const p of l.points) { x0 = Math.min(x0, p.x - p.r); x1 = Math.max(x1, p.x + p.r); y0 = Math.min(y0, p.y - p.r); y1 = Math.max(y1, p.y + p.r) }
    // Room for the names under the lowest points, and for the legend under the documents.
    const padX = Math.min(90, w * 0.12), padY = Math.min(40, h * 0.1), below = state.current.roomy ? 24 : 48
    const k = Math.max(MIN, Math.min(state.current.roomy ? 1.35 : 2, (w - padX * 2) / Math.max(1, x1 - x0), (h - padY * 2 - below) / Math.max(1, y1 - y0)))
    return { k, x: w / 2 - ((x0 + x1) / 2) * k, y: (h - below) / 2 - ((y0 + y1) / 2) * k }
  }, [])
  const zoom = useCallback((by: number, at?: { x: number; y: number }, animate = false) => {
    moved.current = true
    const v = view.current, p = at ?? { x: size.current.w / 2, y: size.current.h / 2 }
    const k = Math.max(MIN, Math.min(MAX, v.k * by))
    go({ k, x: p.x - ((p.x - v.x) / v.k) * k, y: p.y - ((p.y - v.y) / v.k) * k }, animate)
  }, [go])
  const fit = useCallback(() => { moved.current = false; go(fitted()) }, [go, fitted])
  const show = useCallback((id: string, onlyIfOut = false) => {
    const p = layout.current?.byId.get(id)
    if (!p) return
    const v = view.current, { w, h } = size.current
    const x = p.x * v.k + v.x, y = p.y * v.k + v.y
    if (onlyIfOut && x > 60 && y > 40 && x < w - 60 && y < h - 40) return
    moved.current = true
    const k = onlyIfOut ? v.k : Math.max(v.k, state.current.roomy ? 1 : 1.4)
    go({ k, x: w / 2 - p.x * k, y: h / 2 - p.y * k })
  }, [go])
  useImperativeHandle(ref, () => ({ show }), [show])

  useEffect(() => {
    const el = box.current!, c = canvas.current!
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight, dpr = window.devicePixelRatio || 1
      if (!w || !h) return
      const was = size.current
      size.current = { w, h }
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr)
      if (moved.current && was.w) view.current = { ...view.current, x: view.current.x + (w - was.w) / 2, y: view.current.y + (h - was.h) / 2 }
      else view.current = fitted()
      cancelAnimationFrame(frame.current)
      draw() // a resized canvas is empty: draw in the same frame
    }
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    // React's wheel listeners are passive; the page must not scroll while the map zooms.
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1)
      zoom(Math.exp(-Math.max(-120, Math.min(120, delta)) * (e.ctrlKey ? 0.01 : 0.0022)), { x: e.clientX - r.left, y: e.clientY - r.top })
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => { watch.disconnect(); c.removeEventListener('wheel', wheel) }
  }, [draw, fitted, zoom])

  // ---------------------------------------------------------------- the layout
  const scope = `${centre ?? ''}|${roomy ? 'types' : 'documents'}`
  const lastScope = useRef(scope)
  useEffect(() => {
    const same = lastScope.current === scope
    lastScope.current = scope
    const l = layoutOf(points, lines, { centre, roomy, before: same ? layout.current?.byId : undefined })
    if (!same) moved.current = false
    let raf = 0
    const quiet = still()
    // A few steps before the first picture, then it settles on screen; without motion, only the settled map shows.
    let done = l.step(quiet ? 30 : 60)
    const present = () => { layout.current = l; if (!moved.current) view.current = fitted(); setReady(true); redraw() }
    const next = () => {
      if (!done) done = l.step(12)
      if (done || !quiet) present()
      if (!done) raf = requestAnimationFrame(next)
      else box.current?.setAttribute('data-settled', '')
    }
    box.current?.removeAttribute('data-settled')
    if (quiet && !done) { if (!same) setReady(false) } else present()
    raf = requestAnimationFrame(next)
    return () => cancelAnimationFrame(raf)
  }, [points, lines, centre, roomy, scope, fitted, redraw])

  // ---------------------------------------------------------------- the pointer
  const drag = useRef<{ x: number; y: number; far: boolean } | null>(null)
  const pointAt = (e: { clientX: number; clientY: number }): string | null => {
    const r = canvas.current!.getBoundingClientRect(), v = view.current
    const x = (e.clientX - r.left - v.x) / v.k, y = (e.clientY - r.top - v.y) / v.k
    let best: string | null = null, close = Infinity
    for (const p of layout.current?.points ?? []) {
      const d = Math.hypot(p.x - x, p.y - y) - p.r
      if (d < 7 / v.k && d < close) { close = d; best = p.id }
    }
    return best
  }
  const onPointerDown = (e: PointerEvent) => { if (e.button === 0) { drag.current = { x: e.clientX, y: e.clientY, far: false }; e.currentTarget.setPointerCapture(e.pointerId) } }
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current
    if (!d) { setHover(pointAt(e)); return }
    if (!d.far && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return
    cancelAnimationFrame(flight.current)
    d.far = moved.current = true
    view.current = { ...view.current, x: view.current.x + e.clientX - d.x, y: view.current.y + e.clientY - d.y }
    d.x = e.clientX; d.y = e.clientY
    redraw()
  }
  const onPointerUp = (e: PointerEvent) => { const d = drag.current; drag.current = null; if (d && !d.far) onSelect(pointAt(e)) }

  // ---------------------------------------------------------------- the keyboard
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const l = layout.current
    const way = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key]
    if (way) {
      e.preventDefault()
      if (e.shiftKey) { moved.current = true; go({ ...view.current, x: view.current.x - way[0] * 80, y: view.current.y - way[1] * 80 }); return }
      const from = selected ? l?.byId.get(selected) : undefined
      const to = from ? nextPoint(l!.points, from, way) : l?.points.reduce<Placed | undefined>((a, b) => (!a || b.weight > a.weight ? b : a), undefined)
      if (to) { onSelect(to.id); show(to.id, true) }
    } else if (e.key === 'Enter' && selected) { e.preventDefault(); onOpen(selected) }
    else if (e.key === 'Escape' && selected) { e.preventDefault(); e.stopPropagation(); onSelect(null) }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoom(1.35, undefined, true) }
    else if (e.key === '-') { e.preventDefault(); zoom(1 / 1.35, undefined, true) }
    else if (e.key === '0') { e.preventDefault(); fit() }
  }

  return (
    <div ref={box} className="relative size-full overflow-hidden" data-testid="relation-map">
      <canvas ref={canvas} tabIndex={0} role="application" aria-roledescription="map" aria-label={label} aria-describedby="relation-map-keys"
        className={cn('absolute inset-0 size-full touch-none outline-none transition-opacity duration-300 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset motion-reduce:transition-none', ready ? 'opacity-100' : 'opacity-0', hover ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing')}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null }} onPointerLeave={() => setHover(null)}
        onDoubleClick={(e) => { const id = pointAt(e); if (id) onOpen(id) }} onKeyDown={onKeyDown} />
      <p id="relation-map-keys" className="sr-only">Arrow keys go to the next point, Enter opens it, Escape clears the choice. Plus and minus zoom, 0 fits the map, Shift with an arrow key moves it. List shows the same as a table.</p>
      <p className="sr-only" aria-live="polite">{selected && layout.current?.byId.has(selected) ? describe(selected) : ''}</p>
      <div role="group" aria-label="Zoom" className="absolute right-3 bottom-3 flex flex-col overflow-hidden rounded-lg border bg-background shadow-xs">
        {([['Zoom in', '+', Plus, () => zoom(1.35, undefined, true)], ['Zoom out', '-', Minus, () => zoom(1 / 1.35, undefined, true)], ['Fit the map', '0', Maximize, fit]] as const).map(([name, key, Icon, run]) => (
          <Tooltip key={name}><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="rounded-none" aria-label={name} onClick={run}><Icon /></Button></TooltipTrigger><TooltipContent side="left">{name} ({key})</TooltipContent></Tooltip>
        ))}
      </div>
    </div>
  )
}

/** The closest point in the direction of an arrow key. */
function nextPoint(points: Placed[], from: Placed, [dx, dy]: [number, number]): Placed | undefined {
  let best: Placed | undefined, score = Infinity
  for (const p of points) {
    if (p === from) continue
    const along = (p.x - from.x) * dx + (p.y - from.y) * dy, aside = Math.abs((p.x - from.x) * dy) + Math.abs((p.y - from.y) * dx)
    if (along <= 0 || aside > along * 2) continue
    const s = along + aside * 2
    if (s < score) { score = s; best = p }
  }
  return best
}

// ------------------------------------------------------------------------------------------------ painting

type Inks = Record<'ground' | 'text' | 'quiet' | 'line' | 'accent', string>
function readInks(): Inks {
  const s = getComputedStyle(document.documentElement)
  const v = (name: string, or: string) => s.getPropertyValue(name).trim() || or
  return { ground: v('--background', '#ffffff'), text: v('--foreground', '#0d1026'), quiet: v('--muted-foreground', '#545a70'), line: v('--muted-foreground', '#545a70'), accent: v('--primary', '#2b3fd8') }
}

/** Widths of names, kept across frames: measuring text is the slowest part of a frame. */
const widths = new Map<string, number>()
function widthOf(ctx: CanvasRenderingContext2D, text: string, font: string): number {
  const key = `${font}\0${text}`
  let w = widths.get(key)
  if (w === undefined) { if (widths.size > 8000) widths.clear(); ctx.font = font; widths.set(key, (w = ctx.measureText(text).width)) }
  return w
}
const short = (s: string) => (s.length > 32 ? `${s.slice(0, 31).trimEnd()}…` : s)

function paint(ctx: CanvasRenderingContext2D, l: Layout, v: View, { w, h }: { w: number; h: number }, ink: Inks,
  s: { selected: string | null; hover: string | null; near: Map<string, Set<string>>; lines: MapLine[]; roomy?: boolean; centre?: string }) {
  const dpr = window.devicePixelRatio || 1
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const on = s.hover && l.byId.has(s.hover) ? s.hover : s.selected && l.byId.has(s.selected) ? s.selected : null
  const around = on ? s.near.get(on) : undefined
  const lit = (id: string) => !on || id === on || !!around?.has(id)
  const X = (p: Placed) => p.x * v.k + v.x, Y = (p: Placed) => p.y * v.k + v.y
  // Points shrink slower than the map, so a far view still shows them.
  const grow = s.roomy ? v.k : Math.max(0.35, v.k ** 0.7)
  const R = (p: Placed) => Math.max(1.6, p.r * grow)

  // ---- lines: quiet ones in batches, then those of the chosen point
  const line = (m: MapLine, arrow: boolean) => {
    const a = l.byId.get(m.from), b = l.byId.get(m.to)
    if (!a || !b) return
    const x0 = X(a), y0 = Y(a), x1 = X(b), y1 = Y(b)
    if ((x0 < 0 && x1 < 0) || (y0 < 0 && y1 < 0) || (x0 > w && x1 > w) || (y0 > h && y1 > h)) return
    if (a === b) { // a type that points at itself: a loop over the point
      const r = R(a)
      ctx.moveTo(x0 - r * 0.6, y0 - r * 0.8)
      ctx.bezierCurveTo(x0 - r * 1.5, y0 - r * 2.3, x0 + r * 1.5, y0 - r * 2.3, x0 + r * 0.6, y0 - r * 0.8)
      if (arrow) head(ctx, x0 + r * 0.6, y0 - r * 0.8, Math.PI * 0.62)
      return
    }
    // Two directions between the same points bend apart.
    const bend = s.roomy ? 0.14 : 0
    const cx = (x0 + x1) / 2 - (y1 - y0) * bend, cy = (y0 + y1) / 2 + (x1 - x0) * bend
    const inAngle = Math.atan2(y1 - cy, x1 - cx), stop = R(b) + 3
    const ex = arrow ? x1 - Math.cos(inAngle) * stop : x1, ey = arrow ? y1 - Math.sin(inAngle) * stop : y1
    ctx.moveTo(x0, y0)
    if (bend) ctx.quadraticCurveTo(cx, cy, ex, ey); else ctx.lineTo(ex, ey)
    if (arrow) head(ctx, ex, ey, inAngle)
  }
  ctx.strokeStyle = ink.line
  ctx.lineJoin = ctx.lineCap = 'round'
  const dense = s.lines.length > 3000 ? 0.15 : s.lines.length > 800 ? 0.22 : 0.32
  ctx.globalAlpha = on ? dense * 0.35 : dense
  if (s.roomy) for (const m of s.lines) { ctx.lineWidth = m.width; ctx.beginPath(); line(m, true); ctx.stroke() }
  else {
    ctx.lineWidth = Math.max(0.6, Math.min(1.25, v.k))
    for (let i = 0; i < s.lines.length; i += 400) { ctx.beginPath(); for (let j = i; j < Math.min(i + 400, s.lines.length); j++) line(s.lines[j], false); ctx.stroke() }
  }
  if (on) {
    ctx.strokeStyle = ink.accent
    ctx.globalAlpha = 0.75
    for (const m of s.lines) if (m.from === on || m.to === on) { ctx.lineWidth = s.roomy ? m.width : 1.4; ctx.beginPath(); line(m, true); ctx.stroke() }
  }

  // ---- points, small ones on top of large ones
  const seen: Placed[] = []
  for (const p of l.points) {
    const x = X(p), y = Y(p), r = R(p)
    if (x + r < -40 || y + r < -40 || x - r > w + 40 || y - r > h + 40) continue
    seen.push(p)
    ctx.globalAlpha = lit(p.id) ? 1 : 0.18
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI)
    if (s.roomy) {
      ctx.fillStyle = ink.ground; ctx.fill()
      ctx.globalAlpha *= 0.16; ctx.fillStyle = p.colour; ctx.fill()
      ctx.globalAlpha = lit(p.id) ? 1 : 0.25; ctx.strokeStyle = p.colour; ctx.lineWidth = 2; ctx.stroke()
    } else if (p.hollow) {
      ctx.fillStyle = ink.ground; ctx.fill()
      ctx.strokeStyle = p.colour; ctx.lineWidth = Math.min(2, r * 0.5); ctx.stroke()
    } else {
      ctx.fillStyle = p.colour; ctx.fill()
      if (r > 3) { ctx.strokeStyle = ink.ground; ctx.lineWidth = 1.25; ctx.stroke() }
    }
    if (p.id === s.selected || p.id === s.centre) {
      ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(x, y, r + 4, 0, 2 * Math.PI)
      ctx.strokeStyle = p.id === s.selected ? ink.accent : ink.quiet; ctx.lineWidth = p.id === s.selected ? 2.25 : 1.25; ctx.stroke()
    }
  }

  // ---- names: the chosen point and its neighbours first, then the most linked, while there is room
  const rank = (p: Placed) => (p.id === s.hover ? 1e9 : p.id === s.selected || p.id === s.centre ? 5e8 : around?.has(p.id) ? 1e8 : 0) + p.weight
  seen.sort((a, b) => rank(b) - rank(a))
  const taken: [number, number, number, number][] = []
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round'
  // A far view names a few, a near one all that fit.
  const most = s.roomy ? 200 : Math.round(Math.min(140, 14 + 60 * v.k ** 1.5))
  let named = 0
  for (const p of seen) {
    const must = p.id === s.hover || p.id === s.selected || p.id === s.centre || (!!s.roomy && v.k > 0.55)
    if (named >= most && !must) { if (!around?.has(p.id)) break }
    if (!lit(p.id) && !must) continue
    const strong = must || s.roomy
    const font = `${strong ? 600 : 500} ${s.roomy ? 13 : 12}px ${FONT}`
    const text = short(p.label), tw = widthOf(ctx, text, font), x = X(p), r = R(p)
    const y = Y(p) + r + (s.roomy ? 8 : 5), th = p.sub ? 32 : 15
    const rect: [number, number, number, number] = [x - tw / 2 - 4, y - 2, x + tw / 2 + 4, y + th]
    if (!must && taken.some((t) => rect[0] < t[2] && rect[2] > t[0] && rect[1] < t[3] && rect[3] > t[1])) continue
    taken.push(rect); named++
    ctx.globalAlpha = 1
    ctx.font = font
    ctx.strokeStyle = ink.ground; ctx.lineWidth = 3.5; ctx.strokeText(text, x, y)
    ctx.fillStyle = ink.text; ctx.fillText(text, x, y)
    if (p.sub) {
      ctx.font = `400 12px ${FONT}`
      ctx.strokeText(p.sub, x, y + 17)
      ctx.fillStyle = ink.quiet; ctx.fillText(p.sub, x, y + 17)
    }
  }
  ctx.globalAlpha = 1
}

function head(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number) {
  for (const side of [2.65, -2.65]) { ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(angle + side) * 7, y + Math.sin(angle + side) * 7) }
}
