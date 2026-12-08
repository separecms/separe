// geopoint: the map field. options.geometry "point" (default) stores a location, optionally with the geocoded address and
// the map zoom; "points", "line", "polygon" and "any" (TES-385) store a GeoJSON geometry. options.bounds limits the map
// area (and the stored positions), options.defaultCenter / defaultZoom set the initial view.
import { defineFieldType, setting, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkEnum, checkSettings, settingPath } from '../check.ts'
import { normalizeGeopoint } from '../shared/values.ts'
import { GEOMETRIES, boundsOf, checkBounds, geometryHint, geometryOf, geometryTs, inBounds, normalizeGeometry, outsideBounds, pointFromGeoJson, validateGeometry } from '../shared/geometry.ts'

const POINT_TS = '{ _type?: "geopoint"; lat: number; lng: number; alt?: number; address?: string; zoom?: number }'

export const geopointType = defineFieldType({
  name: 'geopoint', title: 'Location', category: 'location',
  description: 'A place on a map. options.geometry "point" (default) stores { _type: "geopoint", lat, lng, alt?, address?, zoom? }; ' +
    '"points", "line", "polygon" and "any" store a GeoJSON geometry ([longitude, latitude]; a Polygon is closed rings, the outer ring first, then holes inside it). options.search adds address search (GET /v1/geocode); ' +
    'options.bounds { west, south, east, north } limits the map and the values; options.defaultCenter and defaultZoom set the first view.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { search: 'boolean', defaultZoom: 'number', defaultCenter: 'object', bounds: 'object' })
    out.push(...checkEnum(f, ctx.path, 'geometry', GEOMETRIES))
    const c = setting<Record<string, unknown>>(f, 'defaultCenter')
    if (isObj(c) && (typeof c.lat !== 'number' || typeof c.lng !== 'number')) out.push({ path: settingPath(f, 'defaultCenter', ctx.path), message: 'defaultCenter is { lat, lng }' })
    const z = setting(f, 'defaultZoom')
    if (typeof z === 'number' && (z < 0 || z > 22)) out.push({ path: settingPath(f, 'defaultZoom', ctx.path), message: 'defaultZoom is 0…22' })
    const b = setting(f, 'bounds')
    if (isObj(b)) {
      const problem = checkBounds(b)
      if (problem) out.push({ path: settingPath(f, 'bounds', ctx.path), message: problem })
      else if (isObj(c) && typeof c.lat === 'number' && typeof c.lng === 'number' && !inBounds(boundsOf(f)!, c.lng, c.lat)) out.push({ path: settingPath(f, 'defaultCenter', ctx.path), message: 'defaultCenter must lie inside bounds' })
    }
    return out
  },
  validate(value, f, ctx) {
    const mode = geometryOf(f)
    const bounds = boundsOf(f)
    if (mode !== 'point') return validateGeometry(value, mode, bounds)
    if (!isObj(value) || typeof value.lat !== 'number' || typeof value.lng !== 'number') return [ctx.mismatch('{lat, lng}', value)]
    const out: FieldIssue[] = []
    if (!Number.isFinite(value.lat) || value.lat < -90 || value.lat > 90) out.push({ code: 'invalid_geopoint', level: 'error', at: 'lat', received: value.lat, message: 'Latitude must be between -90 and 90' })
    if (!Number.isFinite(value.lng) || value.lng < -180 || value.lng > 180) out.push({ code: 'invalid_geopoint', level: 'error', at: 'lng', received: value.lng, message: 'Longitude must be between -180 and 180' })
    if (value.alt !== undefined && typeof value.alt !== 'number') out.push({ code: 'type_mismatch', level: 'error', at: 'alt', message: 'alt must be a number (metres)' })
    if (value.address !== undefined && typeof value.address !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'address', message: 'address must be a string' })
    if (value.zoom !== undefined && (typeof value.zoom !== 'number' || value.zoom < 0 || value.zoom > 22)) out.push({ code: 'type_mismatch', level: 'error', at: 'zoom', message: 'zoom must be a number from 0 to 22' })
    if (bounds && !out.length && !inBounds(bounds, value.lng, value.lat)) out.push(outsideBounds(bounds, [value.lng, value.lat]))
    return out
  },
  normalize: (v, f) => { const mode = geometryOf(f); return mode === 'point' ? normalizeGeopoint(pointFromGeoJson(v)) : normalizeGeometry(v, mode) },
  fromForm: (s, f) => { const mode = geometryOf(f); try { return JSON.parse(s) } catch { return mode === 'point' ? normalizeGeopoint(s) : normalizeGeometry(s, mode) } },
  tsType: (f) => { const mode = geometryOf(f); return mode === 'point' ? POINT_TS : geometryTs(mode) },
  agentHint: (f) => {
    const mode = geometryOf(f)
    return mode === 'point' ? '{"lat": 48.1486, "lng": 17.1077, "address"?: "Bratislava"}; "48.1486, 17.1077" and a GeoJSON Point are accepted' : geometryHint(mode)
  },
  describe: (f) => { const mode = geometryOf(f); return mode === 'point' ? 'geopoint' : `geopoint(${mode})` },
  groq: 'geo(field) is the value as GeoJSON for every geometry; geo::distance(a, b) (metres, points), geo::contains(area, point) and geo::intersects(a, b) work on map fields',
  optionsSchema: {
    type: 'object',
    properties: {
      geometry: { type: 'string', enum: [...GEOMETRIES], default: 'point', title: 'Geometry', description: 'point (default; { lat, lng }), points, line, polygon or any (GeoJSON)' },
      search: { type: 'boolean', title: 'Address search' },
      defaultCenter: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' } }, title: 'Initial map centre' },
      defaultZoom: { type: 'number', minimum: 0, maximum: 22, title: 'Initial zoom' },
      bounds: { type: 'object', title: 'Map area', description: 'Limits the map and the stored positions', properties: { west: { type: 'number' }, south: { type: 'number' }, east: { type: 'number' }, north: { type: 'number' } } },
    },
  },
})
