// TES-385: the map field's geometries. A `geopoint` field with options.geometry "point" (the default) stores
// { _type: "geopoint", lat, lng, … } as before; "points", "line", "polygon" and "any" store a GeoJSON geometry
// (RFC 7946: positions are [lng, lat], polygon rings are closed). These helpers validate and normalize them, check
// per-field bounds and describe the shapes for typegen, JSON Schema and agents.
import type { FieldIssue } from '../registry.ts'

export const GEOMETRIES = ['point', 'points', 'line', 'polygon', 'any'] as const
export type Geometry = (typeof GEOMETRIES)[number]
export type GeoJsonType = 'Point' | 'MultiPoint' | 'LineString' | 'Polygon'

/** The GeoJSON types a geometry mode stores. */
export const GEOJSON_TYPES: Record<Exclude<Geometry, 'point'>, GeoJsonType[]> = {
  points: ['MultiPoint'], line: ['LineString'], polygon: ['Polygon'], any: ['Point', 'MultiPoint', 'LineString', 'Polygon'],
}
/** At most this many positions in one value (a document stays small; the Studio stays responsive). */
export const MAX_POSITIONS = 10_000

export interface Bounds { west: number; south: number; east: number; north: number }

type Pos = [number, number]
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** options.geometry of a field (anything unknown counts as the default, "point"). */
export function geometryOf(f: { options?: Obj }): Geometry {
  const g = (f as Obj).geometry ?? f.options?.geometry
  return GEOMETRIES.includes(g as Geometry) ? (g as Geometry) : 'point'
}

/** options.bounds when it is a valid { west, south, east, north } box. */
export function boundsOf(f: { options?: Obj }): Bounds | undefined {
  const b = (f as Obj).bounds ?? f.options?.bounds
  return isObj(b) && num(b.west) && num(b.south) && num(b.east) && num(b.north) ? (b as unknown as Bounds) : undefined
}

/** Meta-validation of options.bounds: four numbers in range, south < north and west < east. */
export function checkBounds(b: unknown): string | null {
  if (!isObj(b)) return 'bounds is { west, south, east, north } in degrees'
  const extra = Object.keys(b).filter((k) => !['west', 'south', 'east', 'north'].includes(k))
  if (extra.length) return `bounds has unknown keys: ${extra.join(', ')} (west, south, east, north)`
  if (![b.west, b.south, b.east, b.north].every(num)) return 'bounds is { west, south, east, north } with four numbers'
  const { west, south, east, north } = b as unknown as Bounds
  if (south < -90 || north > 90 || west < -180 || east > 180) return 'bounds: latitudes are -90…90 and longitudes -180…180'
  if (south >= north) return 'bounds: south must be less than north'
  if (west >= east) return 'bounds: west must be less than east'
  return null
}

export const inBounds = (b: Bounds, lng: number, lat: number) => lng >= b.west && lng <= b.east && lat >= b.south && lat <= b.north

// ------------------------------------------------------------------------------------------------ validation

const isPosShape = (v: unknown): v is unknown[] => Array.isArray(v) && (v.length === 2 || v.length === 3)

/** Checks one position; pushes an issue and returns false when it is not a valid [lng, lat] (optionally [lng, lat, alt]). */
function checkPos(p: unknown, at: string, out: FieldIssue[]): p is Pos {
  if (!isPosShape(p) || !p.every(num)) {
    out.push({ code: 'invalid_geometry', level: 'error', at, received: p, message: 'A position is [longitude, latitude] (numbers, longitude first)' })
    return false
  }
  const [lng, lat] = p as number[]
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
    out.push({ code: 'invalid_geometry', level: 'error', at, received: p, message: 'Longitude must be between -180 and 180 and latitude between -90 and 90 (positions are [longitude, latitude])',
      ...(Math.abs(lng) <= 90 && Math.abs(lat) <= 180 ? { hint: 'GeoJSON puts longitude first: did you swap them?' } : {}) })
    return false
  }
  return true
}

/** Validates a stored GeoJSON geometry for a non-point geometry mode. */
export function validateGeometry(value: unknown, mode: Exclude<Geometry, 'point'>, bounds: Bounds | undefined): FieldIssue[] {
  const allowed = GEOJSON_TYPES[mode]
  const expected = allowed.length === 1 ? `a GeoJSON ${allowed[0]}` : `a GeoJSON ${allowed.join(', ')}`
  if (!isObj(value) || typeof value.type !== 'string') {
    return [{ code: 'type_mismatch', level: 'error', stop: true, received: value, message: `Expected ${expected} ({ "type": "${allowed[0]}", "coordinates": … })` }]
  }
  if (!allowed.includes(value.type as GeoJsonType)) {
    return [{ code: 'invalid_geometry', level: 'error', stop: true, at: 'type', received: value.type, message: `This field stores ${expected}, not ${value.type}`,
      ...(mode === 'any' ? {} : { hint: 'Set options.geometry to "any" to allow other shapes' }) }]
  }
  const out: FieldIssue[] = []
  const extra = Object.keys(value).filter((k) => !['type', 'coordinates', 'bbox', '_key', '_type'].includes(k))
  if (extra.length) out.push({ code: 'invalid_geometry', level: 'warning', at: extra[0], message: `Unknown key${extra.length > 1 ? 's' : ''} ${extra.join(', ')} (a geometry has type and coordinates)` })
  const c = value.coordinates
  const positions: Pos[] = []
  const list = (arr: unknown, at: string, min: number, what: string): boolean => {
    if (!Array.isArray(arr)) { out.push({ code: 'invalid_geometry', level: 'error', at, received: arr, message: `${what} is a list of [longitude, latitude] positions` }); return false }
    if (arr.length < min) { out.push({ code: 'invalid_geometry', level: 'error', at, message: `${what} needs at least ${min} position${min === 1 ? '' : 's'}` }); return false }
    let ok = true
    arr.forEach((p, i) => { if (checkPos(p, `${at}[${i}]`, out)) positions.push(p as Pos); else ok = false })
    return ok
  }
  switch (value.type as GeoJsonType) {
    case 'Point': if (checkPos(c, 'coordinates', out)) positions.push(c as Pos); break
    case 'MultiPoint': list(c, 'coordinates', 1, 'A set of points'); break
    case 'LineString': list(c, 'coordinates', 2, 'A line'); break
    case 'Polygon': {
      if (!Array.isArray(c) || c.length === 0) { out.push({ code: 'invalid_geometry', level: 'error', at: 'coordinates', received: c, message: 'A polygon is a list of rings: [[[lng, lat], …]] (the outer ring first, then holes)' }); break }
      let rings = true
      c.forEach((ring, i) => {
        if (!list(ring, `coordinates[${i}]`, 4, i === 0 ? 'The outer ring' : 'A hole')) { rings = false; return }
        const r = ring as Pos[], a = r[0], b = r[r.length - 1]
        if (a[0] !== b[0] || a[1] !== b[1]) { rings = false; out.push({ code: 'invalid_geometry', level: 'error', at: `coordinates[${i}]`, message: 'A polygon ring must end where it starts', hint: 'Repeat the first position at the end (the server closes rings you send without it)' }) }
      })
      // TES-390: holes lie inside the outer ring and do not overlap each other (checked once every ring is readable).
      if (rings && c.length > 1) out.push(...holeIssues(c as Pos[][]))
    }
  }
  if (positions.length > MAX_POSITIONS) out.push({ code: 'invalid_geometry', level: 'error', at: 'coordinates', message: `At most ${MAX_POSITIONS} positions (this value has ${positions.length})`, hint: 'Simplify the shape' })
  if (bounds && !out.some((i) => i.level === 'error')) {
    const outside = positions.findIndex(([lng, lat]) => !inBounds(bounds, lng, lat))
    if (outside >= 0) out.push(outsideBounds(bounds, positions[outside], 'coordinates'))
  }
  return out
}

// ------------------------------------------------------------------------------------------------ polygon holes

// Planar geometry in degrees: exact enough for the areas people draw on a map (holes are checked against the rings as
// drawn, like GeoJSON renderers do). Mirrored in admin/src/lib/geometry.ts for the Studio's messages.
const orient = (a: Pos, b: Pos, c: Pos) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
const onSegment = (p: Pos, a: Pos, b: Pos) => orient(a, b, p) === 0 &&
  p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1])

/** Where a position lies relative to a closed ring: inside, on its boundary or outside. */
export function pointInRing(p: Pos, ring: Pos[]): 'in' | 'on' | 'out' {
  let inside = false
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i], b = ring[i + 1]
    if (onSegment(p, a, b)) return 'on'
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside
  }
  return inside ? 'in' : 'out'
}

/** Whether two closed rings have edges that properly cross (touching at a point does not count). */
export function ringsCross(r: Pos[], s: Pos[]): boolean {
  for (let i = 0; i < r.length - 1; i++) {
    const a = r[i], b = r[i + 1]
    const minX = Math.min(a[0], b[0]), maxX = Math.max(a[0], b[0]), minY = Math.min(a[1], b[1]), maxY = Math.max(a[1], b[1])
    for (let j = 0; j < s.length - 1; j++) {
      const c = s[j], d = s[j + 1]
      if (Math.max(c[0], d[0]) < minX || Math.min(c[0], d[0]) > maxX || Math.max(c[1], d[1]) < minY || Math.min(c[1], d[1]) > maxY) continue
      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return true
    }
  }
  return false
}

export interface HoleProblem { hole: number; position?: number; problem: 'outside' | 'crosses' | 'overlaps'; other?: number }

/** Problems of the holes of a polygon (closed rings, the outer ring first): outside the outer ring, crossing it, overlapping another hole. */
export function holeProblems(rings: Pos[][]): HoleProblem[] {
  const [outer, ...holes] = rings
  const out: HoleProblem[] = []
  holes.forEach((h, k) => {
    const hole = k + 1
    const position = h.findIndex((p) => pointInRing(p, outer) === 'out')
    if (position >= 0) { out.push({ hole, position, problem: 'outside' }); return }
    if (ringsCross(h, outer)) { out.push({ hole, problem: 'crosses' }); return }
    for (let j = 0; j < k; j++) {
      const g = holes[j]
      if (ringsCross(h, g) || h.some((p) => pointInRing(p, g) === 'in') || g.some((p) => pointInRing(p, h) === 'in')) { out.push({ hole, problem: 'overlaps', other: j + 1 }); return }
    }
  })
  return out
}

function holeIssues(rings: Pos[][]): FieldIssue[] {
  return holeProblems(rings).map(({ hole, position, problem, other }): FieldIssue => problem === 'outside'
    ? { code: 'invalid_geometry', level: 'error', at: `coordinates[${hole}][${position}]`, received: rings[hole][position!], message: 'A hole must lie inside the outer ring',
        hint: 'Move the position inside the outer ring (coordinates[0]) or remove the hole. Holes come after the outer ring' }
    : problem === 'crosses'
      ? { code: 'invalid_geometry', level: 'error', at: `coordinates[${hole}]`, message: 'A hole must not cross the outer ring', hint: 'Move the hole\'s positions inside the outer ring (coordinates[0])' }
      : { code: 'invalid_geometry', level: 'error', at: `coordinates[${hole}]`, message: `A hole must not overlap another hole (coordinates[${other}])`, hint: 'Merge the two holes into one ring or move them apart' })
}

export function outsideBounds(b: Bounds, [lng, lat]: Pos, at?: string): FieldIssue {
  return { code: 'outside_bounds', level: 'error', ...(at ? { at } : {}), received: [lng, lat],
    message: `Outside this field's map area (longitude ${b.west}…${b.east}, latitude ${b.south}…${b.north})` }
}

// ------------------------------------------------------------------------------------------------ normalization

const latLngPos = (v: unknown): Pos | null => {
  if (!isObj(v)) return null
  const lat = Number(v.lat ?? v.latitude), lng = Number(v.lng ?? v.lon ?? v.longitude)
  return v.lat === undefined && v.latitude === undefined ? null : Number.isFinite(lat) && Number.isFinite(lng) ? [lng, lat] : null
}
const closeRing = (r: unknown): unknown => {
  if (!Array.isArray(r) || r.length < 3 || !r.every((p) => isPosShape(p))) return r
  const a = r[0] as unknown[], b = r[r.length - 1] as unknown[]
  return a[0] === b[0] && a[1] === b[1] ? r : [...r, a]
}

/**
 * Loose input → the stored GeoJSON for a non-point mode. Accepts a geometry, a GeoJSON Feature, JSON text, a
 * { lat, lng } point (any, points) and a list of { lat, lng } (points, line, polygon). Polygon rings are closed.
 * Never throws: what it cannot read is returned unchanged for validation to report.
 */
export function normalizeGeometry(v: unknown, mode: Exclude<Geometry, 'point'>): unknown {
  if (typeof v === 'string') {
    const s = v.trim()
    if (s.startsWith('{') || s.startsWith('[')) { try { v = JSON.parse(s) } catch { return v } }
    else {
      const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s)
      if (!m) return v
      v = { lat: Number(m[1]), lng: Number(m[2]) }
    }
  }
  if (isObj(v) && v.type === 'Feature' && isObj(v.geometry)) v = v.geometry
  if (Array.isArray(v)) {
    const list = v.map(latLngPos)
    if (!list.length || list.some((p) => !p)) return v
    const ps = list as Pos[]
    if (mode === 'points') return { type: 'MultiPoint', coordinates: ps }
    if (mode === 'line') return { type: 'LineString', coordinates: ps }
    if (mode === 'polygon') return { type: 'Polygon', coordinates: [closeRing(ps)] }
    return v
  }
  if (!isObj(v)) return v
  const p = typeof v.type !== 'string' ? latLngPos(v) : null
  if (p) {
    if (mode === 'any') return { type: 'Point', coordinates: p }
    if (mode === 'points') return { type: 'MultiPoint', coordinates: [p] }
    return v
  }
  const out: Obj = { ...v }
  delete out._type
  if (out.type === 'Point' && mode === 'points' && isPosShape(out.coordinates)) return { ...out, type: 'MultiPoint', coordinates: [out.coordinates] }
  if (out.type === 'Polygon' && Array.isArray(out.coordinates)) out.coordinates = out.coordinates.map(closeRing)
  return out
}

/** A GeoJSON Point → the stored geopoint (point mode accepts GeoJSON too). */
export function pointFromGeoJson(v: unknown): unknown {
  if (isObj(v) && v.type === 'Feature' && isObj(v.geometry)) v = v.geometry
  if (isObj(v) && v.type === 'Point' && isPosShape(v.coordinates) && (v.coordinates as unknown[]).every(num)) {
    const [lng, lat, alt] = v.coordinates as number[]
    return { _type: 'geopoint', lat, lng, ...(alt !== undefined ? { alt } : {}) }
  }
  return v
}

// ------------------------------------------------------------------------------------------------ descriptions

const TS: Record<GeoJsonType, string> = {
  Point: '{ type: "Point"; coordinates: [number, number] }',
  MultiPoint: '{ type: "MultiPoint"; coordinates: [number, number][] }',
  LineString: '{ type: "LineString"; coordinates: [number, number][] }',
  Polygon: '{ type: "Polygon"; coordinates: [number, number][][] }',
}
/** TypeScript of the stored value of a non-point mode. */
export const geometryTs = (mode: Exclude<Geometry, 'point'>) => GEOJSON_TYPES[mode].map((t) => TS[t]).join(' | ')
/** TypeScript of the `coordinates` of a GeoJSON type (typegen builds the object around it). */
export const coordinatesTs = (t: GeoJsonType) => (t === 'Point' ? '[number, number]' : t === 'Polygon' ? '[number, number][][]' : '[number, number][]')

const POS = { type: 'array', minItems: 2, maxItems: 3, prefixItems: [{ type: 'number', minimum: -180, maximum: 180 }, { type: 'number', minimum: -90, maximum: 90 }], items: { type: 'number' }, description: '[longitude, latitude]' }
/** JSON Schema of each GeoJSON type a map field stores. */
export const GEOJSON_SCHEMA: Record<GeoJsonType, Record<string, unknown>> = {
  Point: { type: 'object', required: ['type', 'coordinates'], properties: { type: { const: 'Point' }, coordinates: POS } },
  MultiPoint: { type: 'object', required: ['type', 'coordinates'], properties: { type: { const: 'MultiPoint' }, coordinates: { type: 'array', minItems: 1, items: POS } } },
  LineString: { type: 'object', required: ['type', 'coordinates'], properties: { type: { const: 'LineString' }, coordinates: { type: 'array', minItems: 2, items: POS } } },
  Polygon: { type: 'object', required: ['type', 'coordinates'], description: 'Closed rings: the outer ring first, then holes (inside the outer ring, not overlapping each other)', properties: { type: { const: 'Polygon' }, coordinates: { type: 'array', minItems: 1, items: { type: 'array', minItems: 4, items: POS } } } },
}

const EXAMPLES: Record<Exclude<Geometry, 'point'>, string> = {
  points: '{"type": "MultiPoint", "coordinates": [[17.1077, 48.1486], [17.1212, 48.1447]]}',
  line: '{"type": "LineString", "coordinates": [[17.1077, 48.1486], [17.1212, 48.1447]]}',
  polygon: '{"type": "Polygon", "coordinates": [[[17.10, 48.14], [17.12, 48.14], [17.12, 48.16], [17.10, 48.14]]]}',
  any: 'one GeoJSON geometry: Point, MultiPoint, LineString or Polygon, e.g. {"type": "Point", "coordinates": [17.1077, 48.1486]}',
}
export function geometryHint(mode: Exclude<Geometry, 'point'>): string {
  return `${EXAMPLES[mode]} (GeoJSON: [longitude, latitude]${mode === 'polygon' || mode === 'any' ? '; rings are closed for you; polygon holes are more rings after the outer one, inside it' : ''}${mode !== 'any' ? '; a list of {"lat", "lng"} is accepted' : ''})`
}
