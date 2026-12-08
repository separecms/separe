// L2 (TES-182), TES-385: the map field. Address search (`GET /v1/geocode?q=`, OpenStreetMap Nominatim behind the
// server), a lazily loaded MapLibre map (GeopointMap) and exact coordinates.
// options.geometry "point" (default): click to place, drag the pin, zoom is kept. Value { _type: 'geopoint', lat, lng, alt?, address?, zoom? }.
// "points", "line", "polygon", "any": click to add points, drag to move, right-click or Delete removes; the coordinate
// list edits, inserts and removes every point by keyboard. Value: GeoJSON (MultiPoint, LineString, Polygon; "any" also Point).
// TES-390: an area's holes are edited like its outline (Outline / Hole n, Add hole, Delete hole). A click near an edge of
// a ring with three points inserts the vertex into that edge.
import { fieldTitle } from '@/lib/schema'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2, LocateFixed, MapPin, Plus, Search, Trash2, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { opt } from '@/lib/fieldtypes'
import { useOptionalProject } from '@/lib/project'
import {
  boundsOf, geometryOf, holeProblems, holeProblemText, inBounds, insertIndex, KINDS, KIND_LABEL, MIN_POSITIONS, resolveMapStyle, round6, roundPos, shapeOf, toGeoJson,
  type Bounds, type Geometry, type Pos, type Shape, type ShapeKind,
} from '@/lib/geometry'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import type { WidgetProps } from './context'
import { useDebounced } from '@/lib/hooks'

const GeopointMap = lazy(() => import('./GeopointMap'))

export interface Geopoint { _type?: 'geopoint'; lat?: number; lng?: number; alt?: number; address?: string; zoom?: number }
export interface GeocodeResult { lat: number; lng: number; label: string; type?: string }

/** Accepts `{ results: [...] }` or a bare list, with lat/lng or lat/lon and label/displayName/display_name/address. */
export function parseGeocode(data: any): GeocodeResult[] {
  const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : []
  return list.map((r) => ({ lat: Number(r.lat), lng: Number(r.lng ?? r.lon), label: String(r.label ?? r.displayName ?? r.display_name ?? r.address ?? r.name ?? ''), type: r.type }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng))
}

/** The map style of the project (Settings › Media). */
function useMapStyle() {
  const map = useOptionalProject()?.project.settings.map
  return useMemo(() => resolveMapStyle(map), [map?.style, map?.apiKey, map?.attribution])
}

function MapFrame({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="relative isolate h-64 overflow-hidden rounded-lg border bg-muted/40 sm:h-72">
      <Suspense fallback={<Skeleton className="size-full rounded-none" />}>{children}</Suspense>
      {hint && <p className="pointer-events-none absolute inset-x-0 bottom-7 z-[2] mx-auto w-fit max-w-[90%] rounded-full bg-background/90 px-3 py-1 text-center text-xs text-muted-foreground shadow-sm">{hint}</p>}
    </div>
  )
}

export function GeopointInput(props: WidgetProps) {
  return geometryOf(props.field) === 'point' ? <PointInput {...props} /> : <ShapeInput {...props} geometry={geometryOf(props.field) as Exclude<Geometry, 'point'>} />
}

// ------------------------------------------------------------------------------------------------ point (default)

function PointInput({ field, value, onChange, id, readOnly }: WidgetProps<Geopoint>) {
  const v: Geopoint = value && typeof value === 'object' ? value : {}
  const has = typeof v.lat === 'number' && typeof v.lng === 'number'
  const center = opt<{ lat: number; lng: number }>(field, 'defaultCenter')
  const bounds = boundsOf(field)
  const defaultZoom = Number(opt(field, 'defaultZoom') ?? (center || bounds ? 11 : 2))
  const search = opt(field, 'search') !== false
  const style = useMapStyle()
  const [focus, setFocus] = useState<{ center: Pos; zoom: number; key: number } | null>(null)
  const write = (patch: Partial<Geopoint>) => {
    const next: Geopoint = { ...v, ...patch, _type: 'geopoint' }
    for (const k of Object.keys(next) as (keyof Geopoint)[]) if (next[k] === undefined) delete next[k]
    if (next.lat === undefined && next.lng === undefined) return onChange(undefined)
    onChange(next)
  }
  const setNum = (k: 'lat' | 'lng', raw: string) => { const n = raw === '' ? undefined : Number(raw); write({ [k]: Number.isNaN(n) ? undefined : n, address: undefined }) }
  const locate = () => navigator.geolocation?.getCurrentPosition((p) => write({ lat: round6(p.coords.latitude), lng: round6(p.coords.longitude), address: undefined, zoom: 15 }))
  const positions = useMemo<Pos[]>(() => (has ? [[v.lng!, v.lat!]] : []), [has, v.lat, v.lng])
  const outside = has && !inBounds(bounds, [v.lng!, v.lat!])

  return (
    <div className="space-y-2.5">
      {search && !readOnly && <AddressSearch bounds={bounds} onPick={(r) => {
        const zoom = Math.max(v.zoom ?? 0, 15)
        write({ lat: round6(r.lat), lng: round6(r.lng), address: r.label, zoom })
        setFocus({ center: [r.lng, r.lat], zoom, key: Date.now() })
      }} />}
      <MapFrame hint={!has ? (readOnly ? 'No location' : 'Click the map to place a pin') : undefined}>
        <GeopointMap style={style} kind="Point" positions={positions} center={center ? [center.lng, center.lat] : undefined} zoom={v.zoom ?? (has ? 14 : defaultZoom)} bounds={bounds}
          readOnly={readOnly} label={fieldTitle(field)} focus={focus}
          onAdd={(p) => write({ lng: round6(p[0]), lat: round6(p[1]), address: undefined })} onMove={(_i, p) => write({ lng: round6(p[0]), lat: round6(p[1]), address: undefined })}
          onZoom={(zoom) => has && zoom !== v.zoom && write({ zoom })} />
      </MapFrame>
      {v.address && <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><MapPin className="mt-px size-3.5 shrink-0" />{v.address}</p>}
      {outside && <p className="text-xs text-destructive">This location is outside the field's map area.</p>}
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1"><Label htmlFor={id} className="text-xs text-muted-foreground">Latitude</Label><Input id={id} type="number" step="any" min={-90} max={90} className="w-32 tabular-nums" value={v.lat ?? ''} readOnly={readOnly} onChange={(e) => setNum('lat', e.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor={id + '-lng'} className="text-xs text-muted-foreground">Longitude</Label><Input id={id + '-lng'} type="number" step="any" min={-180} max={180} className="w-32 tabular-nums" value={v.lng ?? ''} readOnly={readOnly} onChange={(e) => setNum('lng', e.target.value)} /></div>
        {!readOnly && typeof navigator !== 'undefined' && 'geolocation' in navigator && <Button type="button" variant="ghost" size="sm" onClick={locate}><LocateFixed />My location</Button>}
        {has && <Button type="button" variant="ghost" size="sm" asChild><a target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${v.lat}&mlon=${v.lng}#map=${v.zoom ?? 14}/${v.lat}/${v.lng}`}><MapPin />Open map</a></Button>}
        {has && !readOnly && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => onChange(undefined)}><X />Clear</Button>}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ points, line, polygon, any

const HINT: Record<ShapeKind, string> = {
  Point: 'Click the map to place the point',
  MultiPoint: 'Click the map to add points',
  LineString: 'Click the map to draw the line, point by point',
  Polygon: 'Click the map to outline the area (at least 3 points)',
}

function ShapeInput({ field, value, onChange, id, readOnly, geometry }: WidgetProps & { geometry: Exclude<Geometry, 'point'> }) {
  const stored = useMemo(() => shapeOf(value), [value])
  const kinds = KINDS[geometry]
  const [pickedKind, setPickedKind] = useState<ShapeKind>(kinds[0])
  const kind: ShapeKind = stored && kinds.includes(stored.kind) ? stored.kind : pickedKind
  const shape: Shape = stored && stored.kind === kind ? stored : { kind, positions: [], holes: [] }
  const ps = shape.positions
  const holes = shape.holes
  const center = opt<{ lat: number; lng: number }>(field, 'defaultCenter')
  const bounds = boundsOf(field)
  const defaultZoom = Number(opt(field, 'defaultZoom') ?? (center || bounds ? 11 : 2))
  const search = opt(field, 'search') !== false
  const style = useMapStyle()
  const [selected, setSelected] = useState<number | null>(null)
  const [focus, setFocus] = useState<{ center: Pos; zoom: number; key: number } | null>(null)
  // TES-390: the ring being edited in an area: 0 is the outline, n is hole n; holes.length + 1 is a new, empty hole.
  const [ringPick, setRingPick] = useState(0)
  const ring = kind === 'Polygon' && ringPick <= holes.length + 1 ? ringPick : 0
  const drawingHole = ring > holes.length
  const active: Pos[] = ring === 0 ? ps : holes[ring - 1] ?? []
  const rows = useRef<HTMLOListElement>(null)
  const focusRow = useRef<{ row: number; length: number } | null>(null)
  const uid = useId()

  const write = (positions: Pos[], nextHoles: Pos[][] = holes, k: ShapeKind = kind) => {
    onChange(toGeoJson({ kind: k, positions: positions.map(roundPos), holes: k === 'Polygon' ? nextHoles.map((h) => h.map(roundPos)) : [] }, value))
  }
  const pickRing = (r: number) => { setRingPick(r); setSelected(null) }
  /** Writes the ring being edited. A hole without points is dropped and the outline is edited again. */
  const writeActive = (next: Pos[]) => {
    if (ring === 0) return write(next)
    const nextHoles = [...holes]
    if (!next.length) { nextHoles.splice(ring - 1, 1); pickRing(0) } else nextHoles[ring - 1] = next
    write(ps, nextHoles)
  }
  const insert = (at: number, p: Pos) => { writeActive([...active.slice(0, at), p, ...active.slice(at)]); setSelected(at) }
  /** A click on the map: the point, a new point at the end, or (an area ring with three points) into the nearest edge. */
  const add = (p: Pos) => {
    if (kind === 'Point') return writeActive([p])
    insert(kind === 'Polygon' ? insertIndex(active, p) : active.length, p)
  }
  /** The keyboard row always appends, so typed points keep their order. */
  const append = (p: Pos) => (kind === 'Point' ? writeActive([p]) : insert(active.length, p))
  const move = (i: number, p: Pos) => writeActive(active.map((q, j) => (j === i ? p : q)))
  const remove = (i: number) => { writeActive(active.filter((_, j) => j !== i)); setSelected(null) }
  /** Keyboard insertion: a new point halfway to the next one; its latitude box gets the focus. */
  const insertAfter = (i: number) => {
    const a = active[i], b = active[(i + 1) % active.length]
    focusRow.current = { row: i + 1, length: active.length + 1 }
    insert(i + 1, [round6((a[0] + b[0]) / 2), round6((a[1] + b[1]) / 2)])
  }
  const changeKind = (k: ShapeKind) => {
    if (!k || k === kind) return
    setPickedKind(k)
    pickRing(0)
    if (ps.length) write(k === 'Point' ? ps.slice(0, 1) : ps, holes, k)
  }
  const deleteHole = () => {
    if (!drawingHole) write(ps, holes.filter((_, j) => j !== ring - 1))
    pickRing(0)
  }
  useEffect(() => {
    if (selected === null) return
    rows.current?.querySelector(`[data-row="${selected}"]`)?.scrollIntoView({ block: 'nearest' })
    // After an insertion, once the new row is rendered (focusing earlier would keep the old row's number in its box).
    const f = focusRow.current
    if (f && f.row === selected && f.length === active.length) { focusRow.current = null; rows.current?.querySelector<HTMLInputElement>(`[data-row="${selected}"] input`)?.focus() }
  }, [selected, active.length])

  const what = ring === 0 ? 'point' : `hole ${ring} point`
  const missing = Math.max(0, MIN_POSITIONS[kind] - active.length)
  const holeCount = holes.length ? ` · ${holes.length} hole${holes.length === 1 ? '' : 's'}` : ''
  const status = ring > 0
    ? `Hole ${ring} · ${active.length ? `${active.length} point${active.length === 1 ? '' : 's'}` : 'no points yet'}${missing ? ` · add ${missing} more` : ''}`
    : !ps.length ? `No ${kind === 'Point' ? 'point' : 'points'} yet`
    : `${KIND_LABEL[kind]} · ${ps.length} point${ps.length === 1 ? '' : 's'}${missing ? ` · add ${missing} more` : ''}${holeCount}`
  const outside = [ps, ...holes].flatMap((r, k) => {
    const i = r.findIndex((p) => !inBounds(bounds, p))
    return i < 0 ? [] : [k === 0 ? `Point ${i + 1}` : `Point ${i + 1} of hole ${k}`]
  })[0]
  const problems = kind === 'Polygon' ? holeProblems(ps, holes) : []
  const rings = kind === 'Polygon' ? [ps, ...holes, ...(drawingHole ? [[]] : [])] : undefined
  const hint = !ps.length ? (readOnly ? 'Nothing drawn' : HINT[kind])
    : ring > 0 && !active.length && !readOnly ? 'Click inside the area to draw the hole (at least 3 points)' : undefined

  return (
    <div className="space-y-2.5" data-geometry={geometry}>
      {geometry === 'any' && (
        <ToggleGroup type="single" spacing={2} variant="outline" size="sm" value={kind} onValueChange={(k) => changeKind(k as ShapeKind)} disabled={readOnly} aria-label="Shape" className="flex-wrap">
          {kinds.map((k) => <ToggleGroupItem key={k} value={k}>{KIND_LABEL[k]}</ToggleGroupItem>)}
        </ToggleGroup>
      )}
      {search && !readOnly && <AddressSearch bounds={bounds} onPick={(r) => {
        if (kind === 'Point' || kind === 'MultiPoint') add([round6(r.lng), round6(r.lat)])
        setFocus({ center: [r.lng, r.lat], zoom: 15, key: Date.now() })
      }} />}
      <MapFrame hint={hint}>
        <GeopointMap style={style} kind={kind} positions={active} rings={rings} ring={ring} ringLabel={ring ? `Hole ${ring}` : undefined}
          center={center ? [center.lng, center.lat] : undefined} zoom={ps.length ? 14 : defaultZoom}
          bounds={bounds} readOnly={readOnly} label={fieldTitle(field)} selected={selected} focus={focus}
          onAdd={add} onMove={move} onRemove={remove} onSelect={setSelected} />
      </MapFrame>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="geometry-status">{status}</p>
        {ps.length > 0 && !readOnly && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => { onChange(undefined); setSelected(null); pickRing(0) }}><X />Clear</Button>}
      </div>
      {kind === 'Polygon' && (ps.length >= 3 || holes.length > 0) && (
        <div className="flex flex-wrap items-center gap-2" data-testid="area-rings">
          <ToggleGroup type="single" spacing={2} variant="outline" size="sm" value={String(ring)} onValueChange={(v) => v && pickRing(Number(v))} aria-label="Part of the area to edit" className="flex-wrap">
            <ToggleGroupItem value="0">Outline</ToggleGroupItem>
            {holes.map((_, i) => <ToggleGroupItem key={i} value={String(i + 1)}>Hole {i + 1}</ToggleGroupItem>)}
            {drawingHole && <ToggleGroupItem value={String(ring)}>Hole {ring}</ToggleGroupItem>}
          </ToggleGroup>
          {!readOnly && <Button type="button" variant="outline" size="sm" disabled={ps.length < 3 || drawingHole} onClick={() => pickRing(holes.length + 1)}><Plus />Add hole</Button>}
          {!readOnly && ring > 0 && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={deleteHole}><Trash2 />Delete hole {ring}</Button>}
        </div>
      )}
      {stored && !kinds.includes(stored.kind) && <p className="text-xs text-destructive">This field holds a {KIND_LABEL[stored.kind].toLowerCase()} from before its geometry changed. Drawing replaces it.</p>}
      {outside && <p className="text-xs text-destructive">{outside} is outside the field's map area.</p>}
      {problems.map((p) => <p key={p.hole} className="text-xs text-destructive" data-testid="hole-problem">{holeProblemText(p)}</p>)}
      <div className="rounded-lg border">
        <p id={`${uid}-coords`} className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{ring ? `Coordinates of hole ${ring}` : 'Coordinates'}</p>
        {active.length > 0 && (
          <ol ref={rows} aria-labelledby={`${uid}-coords`} className="max-h-64 divide-y overflow-y-auto">
            {active.map((p, i) => (
              <li key={i} data-row={i} className={cn('flex items-center gap-1.5 px-3 py-1.5', selected === i && 'bg-accent/60')}>
                <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums" aria-hidden="true">{i + 1}</span>
                <CoordInput id={i === 0 && ring === 0 ? id : undefined} label={`Latitude of ${what} ${i + 1}`} value={p[1]} min={-90} max={90} readOnly={readOnly} onFocus={() => setSelected(i)} onCommit={(lat) => move(i, [p[0], lat])} />
                <CoordInput label={`Longitude of ${what} ${i + 1}`} value={p[0]} min={-180} max={180} readOnly={readOnly} onFocus={() => setSelected(i)} onCommit={(lng) => move(i, [lng, p[1]])} />
                {!readOnly && (kind === 'Polygon' ? active.length >= 2 : kind === 'LineString' && i < active.length - 1) && (
                  <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label={`Insert a point after ${what} ${i + 1}`} title="Insert a point after this one" onClick={() => insertAfter(i)}><Plus /></Button>
                )}
                {!readOnly && <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label={`Remove ${what} ${i + 1}`} onClick={() => remove(i)}><Trash2 /></Button>}
              </li>
            ))}
          </ol>
        )}
        {!readOnly && (kind !== 'Point' || !ps.length) && <AddRow bounds={bounds} onAdd={append} first={!active.length} inputId={!ps.length ? id : undefined} />}
        {readOnly && !active.length && <p className="px-3 py-2 text-xs text-muted-foreground">None</p>}
      </div>
    </div>
  )
}

/** A coordinate box that keeps what is typed until it is a number (so "-" or "48." do not clear the point). */
function CoordInput({ value, label, min, max, readOnly, onCommit, onFocus, id }: { value: number; label: string; min: number; max: number; readOnly?: boolean; onCommit: (n: number) => void; onFocus?: () => void; id?: string }) {
  const [text, setText] = useState(String(value))
  const editing = useRef(false)
  useEffect(() => { if (!editing.current) setText(String(value)) }, [value])
  return (
    <Input id={id} type="number" step="any" min={min} max={max} inputMode="decimal" aria-label={label} className="h-8 min-w-0 flex-1 tabular-nums" value={text} readOnly={readOnly}
      onFocus={() => { editing.current = true; onFocus?.() }} onBlur={() => { editing.current = false; setText(String(value)) }}
      onChange={(e) => { setText(e.target.value); const n = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(n) && n >= min && n <= max) onCommit(n) }} />
  )
}

/** Keyboard path for adding a point: latitude, longitude, Add. */
function AddRow({ onAdd, bounds, first, inputId }: { onAdd: (p: Pos) => void; bounds?: Bounds; first: boolean; inputId?: string }) {
  const [lat, setLat] = useState('')
  const [lng, setLng] = useState('')
  const la = Number(lat), ln = Number(lng)
  const valid = lat.trim() !== '' && lng.trim() !== '' && Number.isFinite(la) && Number.isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180
  const submit = () => { if (!valid) return; onAdd([round6(ln), round6(la)]); setLat(''); setLng('') }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); submit() } }
  return (
    <div className={cn('flex items-center gap-2 px-3 py-1.5', !first && 'border-t')}>
      <Plus className="size-3.5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <Input id={inputId} type="number" step="any" inputMode="decimal" aria-label="New point latitude" placeholder="Latitude" className="h-8 min-w-0 flex-1 tabular-nums" value={lat} onChange={(e) => setLat(e.target.value)} onKeyDown={onKey} />
      <Input type="number" step="any" inputMode="decimal" aria-label="New point longitude" placeholder="Longitude" className="h-8 min-w-0 flex-1 tabular-nums" value={lng} onChange={(e) => setLng(e.target.value)} onKeyDown={onKey} />
      <Button type="button" variant="outline" size="sm" className="h-8 shrink-0" disabled={!valid} onClick={submit}
        title={valid && !inBounds(bounds, [ln, la]) ? 'Outside the field\'s map area' : undefined}>Add</Button>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ address search

function AddressSearch({ onPick, bounds }: { onPick: (r: GeocodeResult) => void; bounds?: Bounds }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const dq = useDebounced(q.trim(), 400)
  const uid = useId()
  const box = useRef<HTMLDivElement>(null)
  const res = useQuery({
    queryKey: ['geocode', dq], enabled: dq.length >= 3, staleTime: 5 * 60_000, retry: false,
    queryFn: () => api('/v1/geocode', { query: { q: dq } }).then(parseGeocode),
  })
  // Places outside the field's map area cannot be stored, so they are not offered.
  const all = res.data ?? []
  const list = bounds ? all.filter((r) => inBounds(bounds, [r.lng, r.lat])) : all
  useEffect(() => setActive(0), [dq])
  useEffect(() => {
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [])
  const choose = (r: GeocodeResult) => { onPick(r); setOpen(false); setQ('') }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(list.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (list[active]) choose(list[active]) }
    else if (e.key === 'Escape') setOpen(false)
  }
  const unavailable = res.error instanceof ApiError && [404, 501, 503].includes(res.error.status)
  const showList = open && dq.length >= 3
  return (
    <div ref={box} className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input role="combobox" aria-expanded={showList} aria-controls={`${uid}-list`} aria-activedescendant={showList && list[active] ? `${uid}-${active}` : undefined} aria-autocomplete="list"
        aria-label="Search for an address" placeholder="Search for an address or place…" className="pl-8" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      {res.isFetching && <Loader2 className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
      {showList && (
        <div id={`${uid}-list`} role="listbox" aria-label="Address results" className="absolute inset-x-0 top-full z-[1100] mt-1 max-h-72 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {res.isLoading ? <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Searching…</div>
            : res.error ? <p className="px-2 py-3 text-sm text-muted-foreground">{unavailable ? 'Address search is not available on this server. Click the map or type coordinates.' : 'Search failed. Try again in a moment.'}</p>
            : !list.length ? <p className="px-2 py-3 text-sm text-muted-foreground">{all.length ? `No places for “${dq}” inside this field's map area.` : `No places found for “${dq}”.`}</p>
            : list.map((r, i) => (
              <div key={`${r.lat},${r.lng},${i}`} id={`${uid}-${i}`} role="option" aria-selected={i === active} onPointerDown={(e) => e.preventDefault()} onClick={() => choose(r)} onMouseMove={() => setActive(i)}
                className={cn('flex cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 text-sm', i === active && 'bg-accent')}>
                <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0"><span className="line-clamp-2">{r.label}</span>{r.type && <span className="text-xs text-muted-foreground">{r.type}</span>}</span>
              </div>
            ))}
        </div>
      )}
    </div>
  )
}
