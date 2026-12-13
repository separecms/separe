// TES-655: the address search of map fields (GET /v1/geocode) as an instance setting: Server admin › Site address › Address search,
// GET/PATCH /v1/instance/geocode and update_settings { scope: "instance", section: "geocode" }. One row of `meta`:
// { enabled: false } turns it off; { url } uses another Nominatim-compatible search; nothing stored is the public
// OpenStreetMap Nominatim. A private address works only where the operator allows private networks
// (SEPARE_ALLOW_PRIVATE_NETWORK), as for every other outbound request an admin configures.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'

export const GEOCODE_KEY = 'instance.geocode'
export const PUBLIC_GEOCODER = 'https://nominatim.openstreetmap.org/search'

export interface GeocodeSettings {
  /** false: address search is off (503 geocode_disabled). */
  enabled: boolean
  /** A Nominatim-compatible search URL; null: the public OpenStreetMap Nominatim. */
  url: string | null
}

const invalid = (field: string, message: string, hint: string) => new SepareError(422, 'invalid_geocode_settings', message, { details: { field }, hint })

/** The setting in effect (the defaults where nothing is stored). */
export function geocodeSettings(app: App): GeocodeSettings {
  const v = app.admin.settings.get<Obj>(GEOCODE_KEY)
  return { enabled: !(isObj(v) && v.enabled === false), url: isObj(v) && typeof v.url === 'string' && v.url ? v.url : null }
}

/** GET /v1/instance/geocode: the setting, the URL in use and the default. */
export function describeGeocodeSettings(app: App) {
  const s = geocodeSettings(app)
  return { settings: s, effective: { enabled: s.enabled, url: s.enabled ? s.url ?? PUBLIC_GEOCODER : null }, default: PUBLIC_GEOCODER, source: app.admin.settings.get(GEOCODE_KEY) ? 'stored' : 'default' }
}

/** PATCH /v1/instance/geocode: { enabled?, url? } (null: back to the default); validated, stored unless dryRun. */
export function updateGeocodeSettings(app: App, body: unknown, dryRun: boolean) {
  if (!isObj(body)) throw invalid('', 'The geocode settings must be an object', '{ "enabled": false } turns address search off; { "url": "https://geo.example.com/search" } uses your own Nominatim')
  const unknown = Object.keys(body).filter((k) => !['enabled', 'url', 'dryRun'].includes(k))
  if (unknown.length) throw invalid(unknown[0], `Unknown geocode setting "${unknown[0]}"`, 'Settings: enabled (true | false), url (a Nominatim-compatible search URL, or null for the public OpenStreetMap Nominatim)')
  const cur = geocodeSettings(app)
  const next: GeocodeSettings = { ...cur }
  if (body.enabled !== undefined) {
    if (body.enabled !== null && typeof body.enabled !== 'boolean') throw invalid('enabled', 'enabled must be true or false', '{ "enabled": false } turns address search off')
    next.enabled = body.enabled !== false
  }
  if (body.url !== undefined) {
    if (body.url === null || body.url === '') next.url = null
    else {
      let u: URL
      try { u = new URL(String(body.url)) } catch { throw invalid('url', 'url must be an http(s) URL', 'The search endpoint of a Nominatim-compatible geocoder, e.g. https://geo.example.com/search') }
      if (!/^https?:$/.test(u.protocol) || String(body.url).length > 500 || u.username || u.password || u.search || u.hash) {
        throw invalid('url', 'url must be an http(s) URL of at most 500 characters, without credentials, query or fragment', 'Separe adds the query (q, format, limit, accept-language) itself: e.g. https://geo.example.com/search')
      }
      next.url = u.toString()
    }
  }
  const stored = { ...(next.enabled ? {} : { enabled: false }), ...(next.url ? { url: next.url } : {}) }
  if (!dryRun) app.admin.settings.set(GEOCODE_KEY, Object.keys(stored).length ? stored : null)
  return { ...describeGeocodeSettings(app), ...(dryRun ? { dryRun: true, preview: next } : {}), changed: next.enabled !== cur.enabled || next.url !== cur.url }
}
