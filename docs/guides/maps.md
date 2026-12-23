---
updated: 2026-12-23
---

# Maps

Add a map field, draw places, routes and areas on it in the Studio, and show them on your website. For the exact value shapes and every option, read [Schema: geopoint](../reference/schema/media-and-rich-text.md#geopoint).

**On this page**

- [Add a map field](#add-a-map-field)
- [Draw in the Studio](#draw-in-the-studio)
- [Cut holes in an area](#cut-holes-in-an-area)
- [Agents](#agents)
- [Address search](#address-search)
- [Change the map style](#change-the-map-style)
- [Query map fields](#query-map-fields)
- [Show a map on your website](#show-a-map-on-your-website)
- [Reference](#reference)

## Add a map field

1. Add a `geopoint` field to a document type. Set `options.geometry` for anything other than one point.

   ```ts
   defineType({
     name: 'venue',
     type: 'document',
     fields: [
       defineField({ name: 'name', type: 'string' }),
       defineField({ name: 'location', type: 'geopoint', options: { search: true } }),
       defineField({
         name: 'deliveryArea',
         type: 'geopoint',
         options: { geometry: 'polygon' },
       }),
     ],
   })
   ```

2. Deploy the schema.

   ```bash
   npx separe schema deploy
   ```

The field now shows a map in the Studio. `options.search` adds an [address search](#address-search) above it.

The examples on this page use this `venue` type. In the [demo project](../getting-started/demo.md), the `fieldShowcase` type has a point field `venue` and a polygon field `area`.

To filter places by country (stores in Ireland, offices in Slovakia), add a [`country`](../reference/schema/media-and-rich-text.md#country) field next to the map. It stores the ISO code, such as `"IE"`, which is easier to query than an address.

### Pick a geometry

- **`point`** (the default): one place. This is Sanity's geopoint.
- **`points`**: several places.
- **`line`**: a route.
- **`polygon`**: an area, with optional holes.
- **`any`**: the editor picks one of the four.

A `point` field stores `lat` and `lng` keys. Every other geometry stores GeoJSON, which puts longitude first. The shapes are in [Value shapes](#value-shapes).

### Limit the map to a region

Set `bounds` to keep the map and the values inside a box. Set the first view with `defaultCenter` and `defaultZoom`.

```ts
defineField({
  name: 'stops',
  type: 'geopoint',
  options: {
    geometry: 'points',
    bounds: { west: 16.8, south: 47.9, east: 17.4, north: 48.4 },
    defaultCenter: { lat: 48.1486, lng: 17.1077 },
    defaultZoom: 12,
  },
}),
```

A position outside `bounds` fails validation with `outside_bounds`, so the document cannot be published. Address search offers only places inside `bounds`.

Changing `geometry` on a field with content leaves the old values in their old shape. They fail validation until an editor draws them again. To see how many documents are affected before you deploy:

```bash
npx separe schema diff
```

## Draw in the Studio

**A point**

1. Search for an address, or click the map.
2. Drag the pin to adjust it.
3. Type exact values in **Latitude** and **Longitude** if you have them.

**Points, a line or an area**

1. Click the map to add points in order.
2. Drag a point to move it.
3. Right-click a point to remove it.

In an area with three or more points, a click near an edge inserts the new point into that edge. A line always grows at its end.

**Any shape**

Pick **Point**, **Points**, **Line** or **Area** above the map. The points you drew stay when you switch.

A line needs at least two points and an area three. The status under the map says how many are missing.

### From the keyboard

Everything on the map also works without a mouse.

- **Coordinates list.** Every point has a row under the map. Edit its latitude and longitude, or remove it with its bin button.
- **Add a point.** Type the latitude and the longitude in the last row, then press `Enter`. The point goes at the end.
- **Insert a point.** The plus button on a row of a line or an area inserts a point halfway to the next one. Its latitude box gets the focus.
- **On the map.** `Tab` to a point. The arrow keys move it, `Shift` + arrow moves it further, and `Delete` removes it.

### Zoom and errors

The map zooms with `Ctrl` + scroll (`⌘` + scroll on a Mac) or with two fingers. A plain scroll keeps scrolling the page.

When the map cannot load, the field says why. The browser may have no WebGL 2, the network may be down, or the map style may be wrong. The coordinates list keeps working in every case.

## Cut holes in an area

A hole is an area inside the area that is not part of it, such as a courtyard or a lake. A `polygon` field can have any number of holes.

1. Draw the area's outline (at least three points).
2. Click **Add hole** under the map.
3. Click inside the area to draw the hole, at least three points. Or type them in the coordinates list.
4. Click **Outline** to edit the outline again.

To edit a hole later, pick **Hole 1**, **Hole 2** and so on. The map and the coordinates list then work on that hole: move, insert and remove its points as above. The vertices of the other rings show as small dots.

To remove a hole, pick it and click **Delete hole 1** (the button names the hole). Removing a hole's last point removes the hole too.

A hole must lie inside the outline and must not overlap another hole. The field shows a message when it does not, and the server rejects the value with `invalid_geometry`.

## Agents

Agents write the same values with `create_document` and `edit_document`. `get_schema` with `format: "field-types"` shows each field's shape with an example.

Loose input is normalized on write:

- A list of `{ "lat", "lng" }` objects becomes points, a line or an area.
- A GeoJSON `Feature` is unwrapped to its `geometry`.
- `"48.14, 17.11"` or a GeoJSON `Point` is accepted by a point field.
- Open polygon rings are closed, the outline and every hole.

An area with a hole is a list of rings. The outline comes first, then the holes:

```json
{
  "type": "Polygon",
  "coordinates": [
    [[17.10, 48.14], [17.12, 48.14], [17.12, 48.16], [17.10, 48.16], [17.10, 48.14]],
    [[17.105, 48.145], [17.11, 48.145], [17.11, 48.15], [17.105, 48.145]]
  ]
}
```

`geocode_address` finds the coordinates of an address.

## Address search

`options.search` searches for an address with a geocoder on the server (`GET /v1/geocode`, MCP `geocode_address`). The address goes from the server to the geocoder. The editor's identity does not.

An instance admin picks the geocoder in **Server admin › Site address › Address search**:

- **OpenStreetMap Nominatim** (the default): the public service, at most one search a second for the whole server, with a 24-hour cache.
- **Another Nominatim-compatible search**: your own Nominatim, or a provider with the same API. Enter its search URL, such as `https://geo.example.com/search`, without a query. A private address (a geocoder on the local network) works only where the server allows private networks (`SEPARE_ALLOW_PRIVATE_NETWORK=1`).
- **Off**: editors enter coordinates by hand, and the search answers `503 geocode_disabled`.

Agents change it with `update_settings`:

```json
{
  "name": "update_settings",
  "arguments": {
    "scope": "instance",
    "section": "geocode",
    "value": { "url": "https://geo.example.com/search" }
  }
}
```

The value `{ "enabled": false }` turns the search off, and `{ "url": null }` goes back to the public Nominatim. Over HTTP it is `GET` and `PATCH /v1/instance/geocode` ([HTTP API: address search settings](../reference/http-api/schema-and-structure.md#address-search-settings)).

## Change the map style

The Studio's maps use vector tiles from [OpenFreeMap](https://openfreemap.org) by default. They are free, need no key and show OpenStreetMap data.

1. Open **Settings › Media › Embeds and maps**.
2. Pick another OpenFreeMap style, or **Custom style URL**.
3. For a custom style, paste the style URL. Put `{key}` where the provider expects the key, and fill **API key**.
4. Save. The Studio loads the page again so that its security policy allows the new host.

Style URLs of two common providers:

```text
MapTiler: https://api.maptiler.com/maps/streets-v2/style.json?key={key}
Stadia:   https://tiles.stadiamaps.com/styles/alidade_smooth.json?api_key={key}
```

The key is sent to every editor's browser. Restrict it to your Studio's address in the provider's dashboard.

When a style loads tiles, fonts or icons from another host than the style URL, list that host in `origins` (at most 10). `attribution` (**Extra attribution**) adds a credit line to the map; the built-in styles bring their own credits.

### Change the style over MCP or HTTP

Over MCP, with the `update_settings` tool:

```json
{
  "name": "update_settings",
  "arguments": {
    "section": "map",
    "value": {
      "style": "https://api.maptiler.com/maps/streets-v2/style.json?key={key}",
      "apiKey": "<key>"
    }
  }
}
```

Over HTTP, as a project admin:

```http
PATCH /v1/projects/<project>
Content-Type: application/json

{
  "settings": {
    "map": {
      "style": "https://api.maptiler.com/maps/streets-v2/style.json?key={key}",
      "apiKey": "<key>"
    }
  }
}
```

`null` clears one key. `{ "map": null }` goes back to OpenFreeMap.

> A server with its own `SEPARE_STUDIO_CSP` does not get these hosts added. Add them to its `connect-src` yourself.

## Query map fields

`geo()` returns every map value as GeoJSON, whatever its geometry:

```groq
*[_type == "venue"]{ name, "shape": geo(location) }
```

Find documents near a point:

```groq
// Venues within 2 km of $here, nearest first
*[_type == "venue" && geo::distance(location, $here) < 2000]
  | order(geo::distance(location, $here) asc){ name }
```

Find documents inside an area stored on another document:

```groq
*[_type == "venue"
  && geo::contains(*[_id == "venue-old-town"][0].deliveryArea, location)]{ name }
```

`geo::distance` measures between two points in metres. `geo::contains` and `geo::intersects` work with every shape, and a point inside a hole is not inside the area. See [Geo functions](../reference/groq-lite.md#geo-functions).

## Show a map on your website

1. Query the shapes as GeoJSON features. The examples use the `client` from [Connect any frontend](frontend-integration.md).

   ```ts
   const venues = await client.fetch(
     `*[_type == "venue" && defined(location)]{ name, "shape": geo(location) }`,
   )
   const data = {
     type: 'FeatureCollection',
     features: venues.map((v) => ({
       type: 'Feature',
       properties: { name: v.name },
       geometry: v.shape,
     })),
   }
   ```

2. Hand `data` to a map library: [MapLibre GL](#maplibre-gl) or [Leaflet](#leaflet). Both draw holes as they are.

### MapLibre GL

Vector maps with the same free OpenFreeMap style as the Studio.

```bash
npm install maplibre-gl
```

```ts
import { Map } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

const map = new Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [17.1077, 48.1486],
  zoom: 12,
})

map.on('load', () => {
  map.addSource('venues', { type: 'geojson', data })
  map.addLayer({
    id: 'areas',
    type: 'fill',
    source: 'venues',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#2b3fd8', 'fill-opacity': 0.2 },
  })
  map.addLayer({
    id: 'lines',
    type: 'line',
    source: 'venues',
    paint: { 'line-color': '#2b3fd8', 'line-width': 2 },
  })
  map.addLayer({
    id: 'points',
    type: 'circle',
    source: 'venues',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-color': '#2b3fd8', 'circle-radius': 6 },
  })
})
```

MapLibre draws on WebGL, so render the map in the browser only. In Next.js, that is a client component.

### Leaflet

Raster tiles and a smaller library.

```bash
npm install leaflet
```

```ts
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

const map = L.map('map').setView([48.1486, 17.1077], 12)
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors',
}).addTo(map)
L.geoJSON(data, {
  onEachFeature: (feature, layer) => layer.bindPopup(feature.properties.name),
}).addTo(map)
```

The OpenStreetMap tile servers are for light use only. A busy site needs its own tile provider.

For one `point` field you do not need `geo()`:

```ts
L.marker([location.lat, location.lng]).addTo(map)
```

## Reference

### Value shapes

- **`point`**: `{ "_type": "geopoint", "lat", "lng" }`, plus optional `alt`, `address` and `zoom`.
- **`points`**: a GeoJSON `MultiPoint`, at least one position.
- **`line`**: a GeoJSON `LineString`, at least two positions.
- **`polygon`**: a GeoJSON `Polygon`. The outline comes first, then the holes. Every ring is closed and has at least four positions (three points plus the first one again).
- **`any`**: a GeoJSON `Point`, `MultiPoint`, `LineString` or `Polygon`.

A position is `[longitude, latitude]`. A value holds at most 10,000 positions.

### Validation

- **`invalid_geometry`**: the wrong GeoJSON type, a position out of range, too few positions, an open ring, more than 10,000 positions, or a hole outside the outline, crossing it or overlapping another hole. The `at` path points to the ring or the position, such as `coordinates[1][2]`.
- **`outside_bounds`**: a position, in the outline or in a hole, lies outside `options.bounds`.
- **`invalid_geopoint`**: a `point` value with a latitude or longitude out of range.

All three are listed in [Validation codes](../reference/validation-codes.md).

### More

- Districts as areas and the listings inside them: [Real estate websites](real-estate.md#districts).
- Every option of the field: [Schema: geopoint](../reference/schema/media-and-rich-text.md#geopoint).
- Countries of addresses: [Schema: country](../reference/schema/media-and-rich-text.md#country).
- `settings.map` and `400 invalid_map_settings`: [Configuration: project settings](../reference/configuration.md#project-settings).
