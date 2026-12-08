import { isObj } from '../lib/json.ts'
// TES-021: geo::* for GROQ-lite. Values are coerced to GeoJSON geometries the way GROQ's geo() does:
//  - a Separe/Sanity geopoint ({ lat, lng }) → Point,
//  - a GeoJSON geometry ({ type: "Point" | "LineString" | "Polygon" | "MultiPoint" | "MultiLineString" | "MultiPolygon" }),
//  - Separe addition: an array of three or more { lat, lng } points → a Polygon (the ring is closed for you).
// distance is great-circle (metres, points only); contains / intersects are planar on (lng, lat), as in GROQ.

type Pos = [number, number] // [lng, lat]
export type Geo =
  | { type: 'Point'; coordinates: Pos }
  | { type: 'MultiPoint'; coordinates: Pos[] }
  | { type: 'LineString'; coordinates: Pos[] }
  | { type: 'MultiLineString'; coordinates: Pos[][] }
  | { type: 'Polygon'; coordinates: Pos[][] }
  | { type: 'MultiPolygon'; coordinates: Pos[][][] }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isPos = (v: unknown): v is Pos => Array.isArray(v) && v.length >= 2 && num(v[0]) && num(v[1])
const latLngPos = (v: unknown): Pos | null => {
  if (!isObj(v)) return null
  const lng = v.lng ?? v.lon
  return num(v.lat) && num(lng) && v.lat >= -90 && v.lat <= 90 && lng >= -180 && lng <= 180 ? [lng, v.lat] : null
}

/** GROQ geo(): the value as a geometry, or null. */
export function toGeo(v: unknown): Geo | null {
  if (Array.isArray(v)) {
    const ring = v.map(latLngPos)
    if (ring.length < 3 || ring.some((p) => !p)) return null
    return { type: 'Polygon', coordinates: [closeRing(ring as Pos[])] }
  }
  if (!isObj(v)) return null
  const p = latLngPos(v)
  if (p && typeof v.type !== 'string') return { type: 'Point', coordinates: p }
  const c = v.coordinates
  switch (v.type) {
    case 'Point': return isPos(c) ? { type: 'Point', coordinates: [c[0], c[1]] } : null
    case 'MultiPoint': return Array.isArray(c) && c.every(isPos) ? { type: 'MultiPoint', coordinates: c as Pos[] } : null
    case 'LineString': return Array.isArray(c) && c.length >= 2 && c.every(isPos) ? { type: 'LineString', coordinates: c as Pos[] } : null
    case 'MultiLineString': return Array.isArray(c) && c.every((l) => Array.isArray(l) && l.length >= 2 && l.every(isPos)) ? { type: 'MultiLineString', coordinates: c as Pos[][] } : null
    case 'Polygon': return validRings(c) ? { type: 'Polygon', coordinates: (c as Pos[][]).map(closeRing) } : null
    case 'MultiPolygon': return Array.isArray(c) && c.every(validRings) ? { type: 'MultiPolygon', coordinates: (c as Pos[][][]).map((p) => p.map(closeRing)) } : null
  }
  return null
}

const validRings = (c: unknown) => Array.isArray(c) && c.length >= 1 && c.every((r) => Array.isArray(r) && r.length >= 3 && r.every(isPos))
function closeRing(r: Pos[]): Pos[] {
  const a = r[0], b = r[r.length - 1]
  return a[0] === b[0] && a[1] === b[1] ? r : [...r, a]
}

/** WS-Y (Y-02): positions in a geometry. */
function geoSize(g: Geo): number {
  switch (g.type) {
    case 'Point': return 1
    case 'MultiPoint': case 'LineString': return g.coordinates.length
    case 'MultiLineString': case 'Polygon': return g.coordinates.reduce((n, r) => n + r.length, 0)
    case 'MultiPolygon': return g.coordinates.reduce((n, p) => n + p.reduce((m, r) => m + r.length, 0), 0)
  }
}
/** Work of contains / intersects (edge pairs plus the point-in-polygon passes), for the query budget. */
export const geoWork = (a: Geo, b: Geo) => { const n = geoSize(a), m = geoSize(b); return (n + 1) * (m + 1) }

export function latLng(lat: unknown, lng: unknown): Geo | null {
  const p = latLngPos({ lat, lng })
  return p ? { type: 'Point', coordinates: p } : null
}

/** Great-circle distance in metres between two points: haversine on a sphere of radius 6,378,137 m (as Sanity computes it). */
export function geoDistance(a: unknown, b: unknown): number | null {
  const ga = toGeo(a), gb = toGeo(b)
  if (ga?.type !== 'Point' || gb?.type !== 'Point') return null
  const R = 6_378_137
  const rad = Math.PI / 180
  const [lng1, lat1] = ga.coordinates, [lng2, lat2] = gb.coordinates
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

// ---------------------------------------------------------------- planar predicates
type Parts = { points: Pos[]; lines: Pos[][]; polys: Pos[][][] }
function parts(g: Geo): Parts {
  switch (g.type) {
    case 'Point': return { points: [g.coordinates], lines: [], polys: [] }
    case 'MultiPoint': return { points: g.coordinates, lines: [], polys: [] }
    case 'LineString': return { points: [], lines: [g.coordinates], polys: [] }
    case 'MultiLineString': return { points: [], lines: g.coordinates, polys: [] }
    case 'Polygon': return { points: [], lines: [], polys: [g.coordinates] }
    case 'MultiPolygon': return { points: [], lines: [], polys: g.coordinates }
  }
}

const EPS = 1e-12
const cross = (o: Pos, a: Pos, b: Pos) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
const onSegment = (p: Pos, a: Pos, b: Pos) => Math.abs(cross(a, b, p)) <= EPS &&
  p[0] >= Math.min(a[0], b[0]) - EPS && p[0] <= Math.max(a[0], b[0]) + EPS && p[1] >= Math.min(a[1], b[1]) - EPS && p[1] <= Math.max(a[1], b[1]) + EPS
function segmentsIntersect(a: Pos, b: Pos, c: Pos, d: Pos): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d)
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return true
  return onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b)
}
/** Segments cross in their interiors (touching at an end or along a boundary does not count). */
function segmentsCross(a: Pos, b: Pos, c: Pos, d: Pos): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d)
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
}
const edges = (line: Pos[]): [Pos, Pos][] => line.slice(1).map((p, i) => [line[i], p])

/** 1 inside, 0 on the boundary, -1 outside (even-odd rule over the outer ring and its holes). */
function inRing(p: Pos, ring: Pos[]): number {
  let inside = false
  for (const [a, b] of edges(ring)) {
    if (onSegment(p, a, b)) return 0
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside
  }
  return inside ? 1 : -1
}
function inPolygon(p: Pos, poly: Pos[][]): number {
  const outer = inRing(p, poly[0])
  if (outer <= 0) return outer
  for (const hole of poly.slice(1)) {
    const h = inRing(p, hole)
    if (h === 0) return 0
    if (h === 1) return -1
  }
  return 1
}
const polyEdges = (poly: Pos[][]) => poly.flatMap(edges)

function pointIntersects(p: Pos, g: Parts): boolean {
  return g.points.some((q) => Math.abs(q[0] - p[0]) <= EPS && Math.abs(q[1] - p[1]) <= EPS)
    || g.lines.some((l) => edges(l).some(([a, b]) => onSegment(p, a, b)))
    || g.polys.some((poly) => inPolygon(p, poly) >= 0)
}

export function geoIntersects(a: unknown, b: unknown): boolean | null {
  const ga = toGeo(a), gb = toGeo(b)
  if (!ga || !gb) return null
  const A = parts(ga), B = parts(gb)
  if (A.points.some((p) => pointIntersects(p, B)) || B.points.some((p) => pointIntersects(p, A))) return true
  const segA = [...A.lines.flatMap(edges), ...A.polys.flatMap(polyEdges)]
  const segB = [...B.lines.flatMap(edges), ...B.polys.flatMap(polyEdges)]
  if (segA.some(([p, q]) => segB.some(([r, s]) => segmentsIntersect(p, q, r, s)))) return true
  // No crossing edges: one shape may lie entirely inside a polygon of the other.
  const firstVertex = (g: Parts): Pos[] => [...g.lines.map((l) => l[0]), ...g.polys.map((p) => p[0][0])]
  return firstVertex(A).some((p) => B.polys.some((poly) => inPolygon(p, poly) >= 0)) || firstVertex(B).some((p) => A.polys.some((poly) => inPolygon(p, poly) >= 0))
}

/** a contains b: every point of b is inside a or on its boundary, and no edge of b leaves a. Planar. */
export function geoContains(a: unknown, b: unknown): boolean | null {
  const ga = toGeo(a), gb = toGeo(b)
  if (!ga || !gb) return null
  const A = parts(ga), B = parts(gb)
  const verts = [...B.points, ...B.lines.flat(), ...B.polys.flatMap((p) => p.flat())]
  // A point or a line contains only points and lines lying on it (approximated by b's vertices).
  if (!A.polys.length) return !B.polys.length && verts.every((p) => pointIntersects(p, A))
  const segB = [...B.lines.flatMap(edges), ...B.polys.flatMap(polyEdges)]
  return A.polys.some((poly) => verts.every((p) => inPolygon(p, poly) >= 0)
    && !segB.some(([p, q]) => polyEdges(poly).some(([r, s]) => segmentsCross(p, q, r, s)))
    // an edge whose ends are both on the boundary can still cut across a concave notch: check its midpoint
    && segB.every(([p, q]) => inPolygon([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], poly) >= 0))
}
