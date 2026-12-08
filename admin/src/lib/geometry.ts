// TES-385: the map field's values in the Studio. options.geometry "point" (default) stores { _type: 'geopoint', lat,
// lng, … }; the other geometries store GeoJSON (mirrors src/schema/fields/shared/geometry.ts). The editor works on a
// flat list of [lng, lat] positions per shape kind; polygon rings (the outline and its holes, TES-390) are edited open
// and closed on write.

export type Geometry = 'point' | 'points' | 'line' | 'polygon' | 'any'
export type ShapeKind = 'Point' | 'MultiPoint' | 'LineString' | 'Polygon'
export type Pos = [number, number] // [lng, lat]
export interface Bounds { west: number; south: number; east: number; north: number }
export interface GeoJsonValue { type: ShapeKind; coordinates: unknown; _key?: string; _type?: string }

export const GEOMETRIES: Geometry[] = ['point', 'points', 'line', 'polygon', 'any']
/** The shape kinds a geometry allows (the first is the default for a new value). */
export const KINDS: Record<Geometry, ShapeKind[]> = {
  point: ['Point'], points: ['MultiPoint'], line: ['LineString'], polygon: ['Polygon'], any: ['Point', 'MultiPoint', 'LineString', 'Polygon'],
}
export const KIND_LABEL: Record<ShapeKind, string> = { Point: 'Point', MultiPoint: 'Points', LineString: 'Line', Polygon: 'Area' }
/** Fewest positions a kind needs to be valid. */
export const MIN_POSITIONS: Record<ShapeKind, number> = { Point: 1, MultiPoint: 1, LineString: 2, Polygon: 3 }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isPos = (v: unknown): v is Pos => Array.isArray(v) && v.length >= 2 && num(v[0]) && num(v[1])

type FieldLike = Record<string, any> | undefined
const setting = (f: FieldLike, key: string): unknown => f?.[key] ?? f?.options?.[key]

/** options.geometry of a field definition (field-level keys count too, like Sanity). */
export function geometryOf(field: FieldLike): Geometry {
  const g = setting(field, 'geometry')
  return GEOMETRIES.includes(g as Geometry) ? (g as Geometry) : 'point'
}
export function boundsOf(field: FieldLike): Bounds | undefined {
  const b = setting(field, 'bounds') as Partial<Bounds> | undefined
  return b && num(b.west) && num(b.south) && num(b.east) && num(b.north) ? (b as Bounds) : undefined
}
export const inBounds = (b: Bounds | undefined, [lng, lat]: Pos) => !b || (lng >= b.west && lng <= b.east && lat >= b.south && lat <= b.north)

/** The editable model of a GeoJSON value: kind, the positions (a polygon's outline) and polygon holes, all rings open. */
export interface Shape { kind: ShapeKind; positions: Pos[]; holes: Pos[][] }

/** A stored value → the editor's shape (null when empty or unreadable). Polygon rings lose their closing position. */
export function shapeOf(v: unknown): Shape | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const g = v as GeoJsonValue
  const c = g.coordinates as unknown
  switch (g.type) {
    case 'Point': return isPos(c) ? { kind: 'Point', positions: [[c[0], c[1]]], holes: [] } : null
    case 'MultiPoint': case 'LineString': return Array.isArray(c) ? { kind: g.type, positions: c.filter(isPos).map((p) => [p[0], p[1]] as Pos), holes: [] } : null
    case 'Polygon': {
      if (!Array.isArray(c) || !c.length) return null
      const rings = (c as unknown[]).map((r) => (Array.isArray(r) ? r.filter(isPos).map((p) => [p[0], p[1]] as Pos) : []))
      return { kind: 'Polygon', positions: openRing(rings[0]), holes: rings.slice(1).map(openRing) }
    }
  }
  const p = v as { lat?: unknown; lng?: unknown }
  const lat = p.lat, lng = p.lng
  if (num(lat) && num(lng)) return { kind: 'Point', positions: [[lng as number, lat as number]], holes: [] }
  return null
}

const openRing = (r: Pos[]) => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r)
const closeRing = (r: Pos[]) => (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) ? [...r, r[0]] : r)

/** The editor's shape → the stored GeoJSON (undefined when there are no positions). Keeps `_key` / `_type` of array items. */
export function toGeoJson(s: Shape, prev?: unknown): GeoJsonValue | undefined {
  if (!s.positions.length) return undefined
  const extra: Partial<GeoJsonValue> = {}
  if (prev && typeof prev === 'object') {
    const o = prev as GeoJsonValue
    if (o._key) extra._key = o._key
    if (o._type) extra._type = o._type
  }
  switch (s.kind) {
    case 'Point': return { ...extra, type: 'Point', coordinates: s.positions[0] }
    case 'MultiPoint': return { ...extra, type: 'MultiPoint', coordinates: s.positions }
    case 'LineString': return { ...extra, type: 'LineString', coordinates: s.positions }
    case 'Polygon': return { ...extra, type: 'Polygon', coordinates: [closeRing(s.positions), ...s.holes.filter((h) => h.length).map(closeRing)] }
  }
}

export const round6 = (n: number) => Math.round(n * 1e6) / 1e6
export const roundPos = ([lng, lat]: Pos): Pos => [round6(lng), round6(lat)]

/** A short summary for lists and previews: "Area · 5 points". */
export function summarizeGeometry(v: unknown): string {
  const s = shapeOf(v)
  if (!s) return ''
  if (s.kind === 'Point') { const [lng, lat] = s.positions[0]; return `${lat.toFixed(4)}, ${lng.toFixed(4)}` }
  const holes = s.holes.length ? ` · ${s.holes.length} hole${s.holes.length === 1 ? '' : 's'}` : ''
  return `${KIND_LABEL[s.kind]} · ${s.positions.length} point${s.positions.length === 1 ? '' : 's'}${holes}`
}

// ------------------------------------------------------------------------------------------------ rings and holes (TES-390)

/**
 * Where a new vertex goes in an open ring of at least three positions: between the two neighbours where it adds the
 * least to the outline, so a click near an edge inserts it there. Returns the index to insert at.
 */
export function insertIndex(ring: Pos[], p: Pos): number {
  if (ring.length < 3) return ring.length
  const k = Math.cos((p[1] * Math.PI) / 180) || 1e-9 // longitude degrees shrink towards the poles
  const d = (a: Pos, b: Pos) => Math.hypot((a[0] - b[0]) * k, a[1] - b[1])
  let best = ring.length, cost = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    const c = d(a, p) + d(p, b) - d(a, b)
    if (c < cost) { cost = c; best = i + 1 }
  }
  return best
}

// Mirrors holeProblems in src/schema/fields/shared/geometry.ts (planar, in degrees), on open rings.
const orient = (a: Pos, b: Pos, c: Pos) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
const onSegment = (p: Pos, a: Pos, b: Pos) => orient(a, b, p) === 0 &&
  p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1])
export function pointInRing(p: Pos, open: Pos[]): 'in' | 'on' | 'out' {
  const ring = closeRing(open)
  let inside = false
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i], b = ring[i + 1]
    if (onSegment(p, a, b)) return 'on'
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside
  }
  return inside ? 'in' : 'out'
}
function ringsCross(open1: Pos[], open2: Pos[]): boolean {
  const r = closeRing(open1), s = closeRing(open2)
  for (let i = 0; i < r.length - 1; i++) for (let j = 0; j < s.length - 1; j++) {
    const a = r[i], b = r[i + 1], c = s[j], d = s[j + 1]
    if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return true
  }
  return false
}

export interface HoleProblem { hole: number; position?: number; problem: 'outside' | 'crosses' | 'overlaps'; other?: number }
/** What is wrong with the holes of an area (1-based hole numbers); holes with fewer than three points are skipped. */
export function holeProblems(outline: Pos[], holes: Pos[][]): HoleProblem[] {
  if (outline.length < 3) return []
  const out: HoleProblem[] = []
  holes.forEach((h, k) => {
    const hole = k + 1
    if (h.length < 3) return
    const position = h.findIndex((p) => pointInRing(p, outline) === 'out')
    if (position >= 0) { out.push({ hole, position, problem: 'outside' }); return }
    if (ringsCross(h, outline)) { out.push({ hole, problem: 'crosses' }); return }
    for (let j = 0; j < k; j++) {
      const g = holes[j]
      if (g.length < 3) continue
      if (ringsCross(h, g) || h.some((p) => pointInRing(p, g) === 'in') || g.some((p) => pointInRing(p, h) === 'in')) { out.push({ hole, problem: 'overlaps', other: j + 1 }); return }
    }
  })
  return out
}
/** A sentence for the editor. */
export function holeProblemText(p: HoleProblem): string {
  return p.problem === 'outside' ? `Point ${p.position! + 1} of hole ${p.hole} is outside the area.`
    : p.problem === 'crosses' ? `Hole ${p.hole} crosses the area's outline.`
    : `Hole ${p.hole} overlaps hole ${p.other}.`
}

/** Bounding box [[west, south], [east, north]] of positions, or null. */
export function bboxOf(ps: Pos[]): [Pos, Pos] | null {
  if (!ps.length) return null
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  for (const [x, y] of ps) { w = Math.min(w, x); s = Math.min(s, y); e = Math.max(e, x); n = Math.max(n, y) }
  return [[w, s], [e, n]]
}

// ------------------------------------------------------------------------------------------------ map style

/** Keep in sync with src/maps/settings.ts. */
export const DEFAULT_MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty'
export interface MapSettings { style?: string; attribution?: string; apiKey?: string; origins?: string[] }
export interface ResolvedStyle { url: string; attribution?: string; custom: boolean; missingKey: boolean }

/** The style URL the Studio loads: the project's (with {key} filled in) or OpenFreeMap. */
export function resolveMapStyle(map: MapSettings | undefined | null): ResolvedStyle {
  const style = map?.style?.trim()
  if (!style) return { url: DEFAULT_MAP_STYLE, attribution: map?.attribution, custom: false, missingKey: false }
  const needsKey = style.includes('{key}')
  return { url: style.replaceAll('{key}', encodeURIComponent(map?.apiKey ?? '')), attribution: map?.attribution, custom: true, missingKey: needsKey && !map?.apiKey }
}
