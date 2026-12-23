// TES-385: the MapLibre GL map behind the map field (and the Maps settings preview). Loaded on demand: its own chunk
// with MapLibre and its CSS, the worker as a separate asset. Vector style from the project (Settings › Media), default
// OpenFreeMap. The small draw helper: click the map to place the point or add a vertex, drag a vertex to move it,
// click a vertex to select it, right-click or Delete removes it; a focused vertex moves with the arrow keys (Shift:
// further). The coordinate list in the input is the full keyboard alternative. Without WebGL 2, or when the style or
// its tiles fail, the map says so and the coordinates still work. TES-390: an area is drawn from all its rings (outline
// and holes); the vertices of the ring being edited are markers, the other rings' vertices small dots.
import { useEffect, useRef, useState } from 'react'
import { AttributionControl, Map as MlMap, Marker, NavigationControl, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { AlertTriangle, Loader2, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { bboxOf, KIND_LABEL, type Bounds, type Pos, type ResolvedStyle, type ShapeKind } from '@/lib/geometry'

setWorkerUrl(workerUrl)

export interface GeopointMapProps {
  style: ResolvedStyle
  kind: ShapeKind
  /** [lng, lat] positions being edited: the point, the points, the line or one polygon ring (without the closing position). */
  positions: Pos[]
  /** A polygon's rings, open: the outline first, then the holes. `positions` is `rings[ring]`. */
  rings?: Pos[][]
  /** Which ring of `rings` is edited (0: the outline). */
  ring?: number
  /** Names the edited ring's vertices for screen readers ("Hole 1 point 2"); default: the kind ("Area point 2"). */
  ringLabel?: string
  /** First view when there are no positions. */
  center?: Pos
  zoom: number
  bounds?: Bounds
  readOnly?: boolean
  label: string
  selected?: number | null
  /** Move the map here (address search); a new `key` moves it again. */
  focus?: { center: Pos; zoom: number; key: number } | null
  onAdd?: (p: Pos) => void
  onMove?: (i: number, p: Pos) => void
  onRemove?: (i: number) => void
  onSelect?: (i: number | null) => void
  onZoom?: (zoom: number) => void
  /** TES-522 (a map view): each pin's accessible name, instead of its coordinates. */
  labels?: string[]
  /** TES-522: a click, Enter or Space on a pin (a map view opens its document); pins are then in the tab order. */
  onActivate?: (i: number) => void
  /** TES-522: when this changes, the map fits every position again (a map view's pins after a filter). */
  fitKey?: string
}

type Failure = 'webgl' | 'style' | 'key'
const SOURCE = 'separe-shape'
/** Vertices beyond this are not in the tab order (the coordinate list is). */
const MAX_TABBABLE = 50

function hasWebgl2(): boolean {
  try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false }
}
/** A theme colour (CSS variable, any CSS colour syntax) as rgb() for MapLibre paint properties. */
function themeColor(name: string, fallback: string): string {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 1
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.fillStyle = fallback
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${g}, ${b})`
  } catch { return fallback }
}
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** What the map draws: `ps` is the ring or line being edited (live while a vertex is dragged), `rings` the whole area. */
function shapeData(kind: ShapeKind, ps: Pos[], rings?: Pos[][], ring = 0): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = []
  const close = (r: Pos[]) => (r.length ? [...r, r[0]] : r)
  if (kind !== 'Polygon') {
    if (kind === 'LineString' && ps.length >= 2) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ps } })
    return { type: 'FeatureCollection', features }
  }
  const [outline, ...holes] = (rings?.length ? rings : [ps]).map((r, i) => (i === ring ? ps : r))
  if (outline.length >= 3) features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [close(outline), ...holes.filter((h) => h.length >= 3).map(close)] } })
  else if (outline.length >= 2) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: outline } })
  // A hole being drawn (two points) shows as a line; vertices of the rings not being edited show as dots.
  for (const h of holes) if (h.length === 2) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: h } })
  const others = [outline, ...holes].filter((_, i) => i !== ring).flat()
  if (others.length) features.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: others } })
  return { type: 'FeatureCollection', features }
}

const PIN = '<svg viewBox="0 0 24 24" class="size-8 drop-shadow-md" aria-hidden="true"><path fill="var(--primary)" stroke="var(--background)" stroke-width="1.5" d="M12 22s7-6.3 7-12a7 7 0 1 0-14 0c0 5.7 7 12 7 12Z"/><circle cx="12" cy="10" r="2.6" fill="var(--background)"/></svg>'

export default function GeopointMap(props: GeopointMapProps) {
  const { style, kind, positions, rings, ring = 0, ringLabel, selected, readOnly, focus } = props
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MlMap | null>(null)
  const markers = useRef<{ marker: Marker; el: HTMLElement }[]>([])
  const markerKind = useRef<string | null>(null)
  const loaded = useRef(false)
  const pendingFocus = useRef<number | null>(null)
  const live = useRef(props)
  live.current = props
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [ready, setReady] = useState(false)
  const [tilesFailed, setTilesFailed] = useState(false)

  // ---------------------------------------------------------------- the map (again on style change or retry)
  useEffect(() => {
    setReady(false); setTilesFailed(false); loaded.current = false
    if (style.missingKey) { setFailure('key'); return }
    if (!el.current || !hasWebgl2()) { setFailure('webgl'); return }
    setFailure(null)
    const p = live.current
    const b = p.bounds
    const first = p.positions[0] ?? p.center ?? (b ? [(b.west + b.east) / 2, (b.south + b.north) / 2] as Pos : [10, 30] as Pos)
    let m: MlMap
    try {
      m = new MlMap({
        container: el.current, style: style.url, center: first, zoom: p.positions.length ? p.zoom : p.center || b ? p.zoom : Math.min(p.zoom, 2),
        maxBounds: b ? [[b.west, b.south], [b.east, b.north]] : undefined, attributionControl: false, cooperativeGestures: true,
        dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: 20,
      })
    } catch { setFailure('webgl'); return }
    m.touchZoomRotate.disableRotation()
    m.keyboard.disableRotation()
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    m.addControl(new AttributionControl({ compact: true, ...(style.attribution ? { customAttribution: style.attribution } : {}) }), 'bottom-right')
    m.getCanvas().setAttribute('aria-label', `Map: ${p.label}`)
    const timer = setTimeout(() => { if (!loaded.current) setFailure('style') }, 20_000)
    m.on('error', (e) => {
      const ev = e as unknown as { sourceId?: string; tile?: unknown }
      if (!loaded.current) { clearTimeout(timer); setFailure('style') }
      else if (ev.sourceId !== SOURCE) setTilesFailed(true)
    })
    m.on('load', () => {
      clearTimeout(timer)
      loaded.current = true
      const primary = themeColor('--primary', '#2b3fd8')
      m.addSource(SOURCE, { type: 'geojson', data: shapeData(live.current.kind, live.current.positions, live.current.rings, live.current.ring) })
      m.addLayer({ id: `${SOURCE}-fill`, type: 'fill', source: SOURCE, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': primary, 'fill-opacity': 0.18 } })
      m.addLayer({ id: `${SOURCE}-line`, type: 'line', source: SOURCE, filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': primary, 'line-width': 3 }, layout: { 'line-join': 'round', 'line-cap': 'round' } })
      m.addLayer({ id: `${SOURCE}-dots`, type: 'circle', source: SOURCE, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': primary, 'circle-radius': 3.5, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } })
      const ps = live.current.rings?.[0] ?? live.current.positions
      if (ps.length > 1) { const box = bboxOf(ps)!; m.fitBounds(box, { padding: 48, maxZoom: 16, animate: false }) }
      setReady(true)
    })
    m.on('click', (e) => {
      const t = e.originalEvent.target as Element | null
      if (live.current.readOnly || t?.closest?.('.maplibregl-marker')) return
      live.current.onAdd?.([e.lngLat.lng, e.lngLat.lat])
    })
    m.on('zoomend', (e) => { if ((e as { originalEvent?: unknown }).originalEvent) live.current.onZoom?.(Math.round(m.getZoom())) })
    map.current = m
    const ro = new ResizeObserver(() => m.resize())
    ro.observe(el.current)
    return () => {
      clearTimeout(timer); ro.disconnect()
      for (const x of markers.current) x.marker.remove()
      markers.current = []; markerKind.current = null
      m.remove(); map.current = null; loaded.current = false
    }
  }, [style.url, style.attribution, style.missingKey, attempt])

  // ---------------------------------------------------------------- shape and vertices follow the value
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    ;(m.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(shapeData(kind, positions, rings, ring))
    const label = (i: number) => {
      const named = live.current.labels?.[i]
      if (named) return named
      const [lng, lat] = positions[i]
      return `${kind === 'Point' ? 'Location' : `${ringLabel ?? KIND_LABEL[kind]} point ${i + 1}`}: ${lat.toFixed(5)}, ${lng.toFixed(5)}`
    }
    if (markers.current.length !== positions.length || markerKind.current !== `${kind}:${ring}` || markers.current.some((x) => x.marker.isDraggable() === !!readOnly)) {
      for (const x of markers.current) x.marker.remove()
      markers.current = positions.map((pos, i) => {
        const node = document.createElement('div')
        node.dataset.vertex = String(i)
        if (kind === 'Point') { node.className = 'separe-pin'; node.innerHTML = PIN }
        else node.className = 'separe-vertex block size-4 rounded-full border-2 border-white bg-primary shadow-md outline-none focus-visible:ring-4 focus-visible:ring-ring/60'
        node.setAttribute('role', 'button')
        node.tabIndex = (!readOnly || live.current.onActivate) && positions.length <= MAX_TABBABLE ? 0 : -1
        node.addEventListener('click', (ev) => { ev.stopPropagation(); if (live.current.onActivate) live.current.onActivate(i); else live.current.onSelect?.(i) })
        node.addEventListener('contextmenu', (ev) => { ev.preventDefault(); if (!live.current.readOnly && live.current.kind !== 'Point') live.current.onRemove?.(i) })
        node.addEventListener('focus', () => live.current.onSelect?.(i))
        node.addEventListener('keydown', (ev) => {
          const mm = map.current
          if ((ev.key === 'Enter' || ev.key === ' ') && live.current.onActivate) { ev.preventDefault(); live.current.onActivate(i); return }
          if (!mm || live.current.readOnly) return
          const step = ev.shiftKey ? 25 : 5
          const d = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[ev.key]
          if (d) {
            ev.preventDefault(); ev.stopPropagation()
            const at = mm.project(live.current.positions[i])
            const ll = mm.unproject([at.x + d[0], at.y + d[1]])
            live.current.onMove?.(i, [ll.lng, ll.lat])
          } else if ((ev.key === 'Delete' || ev.key === 'Backspace') && live.current.kind !== 'Point') {
            ev.preventDefault()
            pendingFocus.current = Math.max(0, i - 1)
            live.current.onRemove?.(i)
          } else if (ev.key === 'Escape') { live.current.onSelect?.(null); (ev.target as HTMLElement).blur() }
        })
        const marker = new Marker({ element: node, draggable: !readOnly, anchor: kind === 'Point' ? 'bottom' : 'center' }).setLngLat(pos).addTo(m)
        marker.on('drag', () => {
          const ll = marker.getLngLat()
          const ps = live.current.positions.map((q, j) => (j === i ? [ll.lng, ll.lat] as Pos : q))
          ;(m.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(shapeData(live.current.kind, ps, live.current.rings, live.current.ring))
        })
        marker.on('dragend', () => { const ll = marker.getLngLat(); live.current.onMove?.(i, [ll.lng, ll.lat]) })
        return { marker, el: node }
      })
      markerKind.current = `${kind}:${ring}`
      const f = pendingFocus.current
      pendingFocus.current = null
      if (f !== null) markers.current[Math.min(f, markers.current.length - 1)]?.el.focus()
    } else {
      markers.current.forEach((x, i) => x.marker.setLngLat(positions[i]))
    }
    markers.current.forEach((x, i) => {
      x.el.setAttribute('aria-label', label(i))
      x.el.setAttribute('aria-pressed', String(selected === i))
      x.el.classList.toggle('ring-4', selected === i && kind !== 'Point')
      x.el.classList.toggle('ring-primary/40', selected === i && kind !== 'Point')
    })
    // A point set from outside (coordinates, search) comes into view.
    if (kind === 'Point' && positions[0] && !m.getBounds().contains(positions[0])) m.easeTo({ center: positions[0], duration: reducedMotion() ? 0 : 500 })
  }, [ready, kind, positions, rings, ring, ringLabel, selected, readOnly, props.labels])

  // TES-522: a map view fits its pins again when they change.
  useEffect(() => {
    const m = map.current
    if (!m || !ready || props.fitKey === undefined || !positions.length) return
    if (positions.length > 1) m.fitBounds(bboxOf(positions)!, { padding: 48, maxZoom: 14, animate: !reducedMotion() })
    else m.easeTo({ center: positions[0], zoom: Math.max(m.getZoom(), 12), duration: reducedMotion() ? 0 : 500 })
  }, [ready, props.fitKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current
    if (!m || !ready || !focus) return
    m.flyTo({ center: focus.center, zoom: focus.zoom, duration: reducedMotion() ? 0 : 900 })
  }, [ready, focus?.key])

  const retry = () => { setFailure(null); setAttempt((a) => a + 1) }
  return (
    <div className="relative size-full">
      <div ref={el} data-testid="map-canvas" className="separe-map size-full dark:[&_.maplibregl-canvas]:brightness-90 [&_.maplibregl-ctrl-attrib]:text-[10px]" />
      {!failure && !ready && (
        <div className="absolute inset-0 grid place-items-center bg-muted/60" role="status">
          <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading map…</span>
        </div>
      )}
      {failure && (
        <div className="absolute inset-0 grid place-items-center bg-muted p-4 text-center" role="alert" data-testid="map-error">
          <div className="max-w-xs space-y-2">
            <AlertTriangle className="mx-auto size-5 text-muted-foreground" />
            <p className="text-sm font-medium">{failure === 'webgl' ? 'This browser cannot show the map' : failure === 'key' ? 'The map style needs an API key' : 'The map could not load'}</p>
            <p className="text-xs text-muted-foreground">
              {failure === 'webgl' ? 'WebGL 2 is turned off or not supported. Enter the coordinates below.'
                : failure === 'key' ? 'Add the key in Settings › Media › Embeds and maps, or enter the coordinates below.'
                : 'Check the connection or the map style in Settings › Media › Embeds and maps. The coordinates below still work.'}
            </p>
            {failure === 'style' && <Button type="button" size="sm" variant="outline" onClick={retry}><RotateCw />Try again</Button>}
          </div>
        </div>
      )}
      {ready && tilesFailed && (
        <div className="absolute top-2 left-2 z-[2] flex max-w-[calc(100%-4rem)] items-center gap-2 rounded-md border bg-background/95 py-1 pr-1 pl-2.5 text-xs shadow-sm" role="status">
          <span className="min-w-0">Some map tiles did not load.</span>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={retry}><RotateCw />Retry</Button>
        </div>
      )}
    </div>
  )
}
