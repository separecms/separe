// A map field's geometry as an inline SVG, without a map library or tiles: an area (GeoJSON Polygon, holes included),
// a line (LineString) or points (MultiPoint), plus an optional marker (a point geopoint such as a venue). Positions are
// GeoJSON's [lng, lat]; the drawing uses a simple equirectangular projection, fine at city scale. For a real map with
// tiles, render the same GeoJSON with MapLibre GL or Leaflet (docs/guides/maps.md).
type Position = [number, number]
type Geometry =
  | { type: 'Polygon'; coordinates: Position[][] }
  | { type: 'LineString'; coordinates: Position[] }
  | { type: 'MultiPoint'; coordinates: Position[] }
  | { type: 'Point'; coordinates: Position }
type Marker = { lat: number; lng: number; label?: string }

const W = 640
const H = 400
const PAD = 32

function positionsOf(g: Geometry | null | undefined): Position[] {
  if (!g) return []
  if (g.type === 'Polygon') return g.coordinates.flat()
  if (g.type === 'Point') return [g.coordinates]
  return g.coordinates
}

export function MapShape({ geometry, marker, title }: { geometry?: Geometry | null; marker?: Marker | null; title: string }) {
  const all = [...positionsOf(geometry), ...(marker ? [[marker.lng, marker.lat] as Position] : [])]
  if (!all.length) return null
  const lngs = all.map((p) => p[0]), lats = all.map((p) => p[1])
  // A lone point (an office, a venue) gets a neighbourhood around it, about 600 m across, so it sits in the middle.
  const pad = (lo: number, hi: number, min: number) => (hi - lo < min ? [(lo + hi) / 2 - min / 2, (lo + hi) / 2 + min / 2] : [lo, hi])
  const [west, east] = pad(Math.min(...lngs), Math.max(...lngs), 0.008)
  const [south, north] = pad(Math.min(...lats), Math.max(...lats), 0.005)
  // One degree of longitude is shorter than one of latitude away from the equator.
  const kx = Math.cos(((south + north) / 2) * Math.PI / 180)
  const spanX = Math.max((east - west) * kx, 1e-6), spanY = Math.max(north - south, 1e-6)
  const scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY)
  const ox = (W - spanX * scale) / 2, oy = (H - spanY * scale) / 2
  const xy = ([lng, lat]: Position) => [ox + (lng - west) * kx * scale, oy + (north - lat) * scale].map((n) => n.toFixed(1)).join(',')
  const path = (ring: Position[], close: boolean) => `M${ring.map(xy).join('L')}${close ? 'Z' : ''}`

  return (
    <figure className="map-shape">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        <rect width={W} height={H} className="map-bg" />
        {/* A faint grid, so the drawing reads as a map; decoration only. */}
        <path className="map-grid" d={[...Array.from({ length: 9 }, (_, i) => `M${i * 80} 0V${H}`), ...Array.from({ length: 6 }, (_, i) => `M0 ${i * 80}H${W}`)].join('')} />
        {geometry?.type === 'Polygon' && <path d={geometry.coordinates.map((r) => path(r, true)).join('')} className="map-area" fillRule="evenodd" />}
        {geometry?.type === 'LineString' && <path d={path(geometry.coordinates, false)} className="map-line" />}
        {(geometry?.type === 'MultiPoint' ? geometry.coordinates : geometry?.type === 'Point' ? [geometry.coordinates] : [])
          .map((p, i) => { const [x, y] = xy(p).split(','); return <circle key={i} cx={x} cy={y} r={6} className="map-point" /> })}
        {marker && (() => { const [x, y] = xy([marker.lng, marker.lat]).split(','); return <circle cx={x} cy={y} r={8} className="map-marker"><title>{marker.label ?? 'Marker'}</title></circle> })()}
      </svg>
      <figcaption>
        <span>{title}</span><a href={`https://www.openstreetmap.org/?mlat=${(marker?.lat ?? (south + north) / 2).toFixed(5)}&mlon=${(marker?.lng ?? (west + east) / 2).toFixed(5)}#map=15/${((south + north) / 2).toFixed(5)}/${((west + east) / 2).toFixed(5)}`} rel="noopener noreferrer" target="_blank">Open in OpenStreetMap</a>
      </figcaption>
    </figure>
  )
}
