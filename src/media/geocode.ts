// WS-L: address search for geopoint fields (GET /v1/geocode?q=), proxied to OpenStreetMap Nominatim (or another
// Nominatim-compatible search set in Server admin › Site address › Address search, TES-655: src/media/geocode-settings.ts). Follows the
// Nominatim usage policy: an identifying User-Agent, at most one upstream request per second, and caching. Per-caller
// limits are applied by the route.
import { SepareError } from '../lib/errors.ts'
import { sleep } from '../lib/sleep.ts'
import { allowPrivateNetwork, outboundRequest } from '../lib/outbound.ts' // WS-S guard
import { PUBLIC_GEOCODER, type GeocodeSettings } from './geocode-settings.ts'
import { VERSION } from '../version.ts'

export interface GeocodeResult { lat: number; lng: number; address: string; type?: string; boundingBox?: [number, number, number, number] }
interface GeocodeRequest { maxBytes: number; timeoutMs: number; headers: Record<string, string>; allowPrivate: boolean }
type GeocodeFetcher = (url: string, req: GeocodeRequest) => Promise<{ bytes: Uint8Array }>

async function guardedGet(url: string, req: GeocodeRequest) {
  const res = await outboundRequest(url, { ...req, maxRedirects: 2 })
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
  return { bytes: new Uint8Array(res.body) }
}

const CACHE_TTL_MS = 24 * 3600_000
const CACHE_MAX = 1000
const MAX_BYTES = 256 * 1024
const MIN_INTERVAL_MS = 1000
const MAX_WAITING = 10

export class Geocoder {
  #cache = new Map<string, { at: number; results: GeocodeResult[] }>()
  #next = 0
  #waiting = 0
  fetcher: GeocodeFetcher
  now: () => number = () => Date.now()
  sleep: (ms: number) => Promise<void> = sleep

  constructor(fetcher: GeocodeFetcher = guardedGet) {
    this.fetcher = fetcher
  }

  /** TES-655: `settings` is the instance setting in effect (geocodeSettings(app)): on or off, and the search URL. */
  async search(q: unknown, opts: { limit?: number; lang?: string } = {}, settings: GeocodeSettings = { enabled: true, url: null }): Promise<{ results: GeocodeResult[]; cached: boolean }> {
    if (!settings.enabled) throw new SepareError(503, 'geocode_disabled', 'Address search is turned off on this server', { hint: 'An instance admin turned it off (Server admin › Site address › Address search); enter coordinates by hand' })
    const query = typeof q === 'string' ? q.trim().replace(/\s+/g, ' ') : ''
    if (query.length < 2 || query.length > 200) throw new SepareError(400, 'bad_request', 'q must be 2–200 characters', { hint: 'Search for an address or place, e.g. "Hlavné námestie, Bratislava"' })
    const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 5)), 10)
    const lang = opts.lang && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/.test(opts.lang) ? opts.lang : undefined
    const key = `${settings.url ?? ''}\u0000${lang ?? ''}\u0000${limit}\u0000${query.toLowerCase()}`
    const hit = this.#cache.get(key)
    if (hit && this.now() - hit.at < CACHE_TTL_MS) return { results: hit.results, cached: true }

    const base = settings.url ?? PUBLIC_GEOCODER
    const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: String(limit), addressdetails: '0' })
    if (lang) params.set('accept-language', lang)
    await this.#pace()
    let bytes: Uint8Array
    try {
      // TES-655: an admin's endpoint reaches a private (self-hosted) Nominatim only where the operator allows private networks.
      ;({ bytes } = await this.fetcher(`${base}?${params}`, {
        maxBytes: MAX_BYTES, allowPrivate: !!settings.url && allowPrivateNetwork(), timeoutMs: 8_000,
        headers: { 'user-agent': `Separe/${VERSION} (self-hosted headless CMS; map field address search)`, accept: 'application/json' },
      }))
    } catch (e) {
      throw new SepareError(502, 'geocode_failed', `Address search failed: ${e instanceof Error ? e.message : String(e)}`, { hint: 'Try again later or enter coordinates by hand' })
    }
    let raw: unknown
    try { raw = JSON.parse(new TextDecoder().decode(bytes)) } catch { throw new SepareError(502, 'geocode_failed', 'Address search returned an invalid response') }
    const results = (Array.isArray(raw) ? raw : []).slice(0, limit).flatMap((r): GeocodeResult[] => {
      const lat = Number(r?.lat), lng = Number(r?.lon)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return []
      const bb = Array.isArray(r.boundingbox) && r.boundingbox.length === 4 ? r.boundingbox.map(Number) as [number, number, number, number] : undefined
      return [{ lat, lng, address: String(r.display_name ?? '').slice(0, 300), ...(r.type ? { type: String(r.type) } : {}), ...(bb && bb.every(Number.isFinite) ? { boundingBox: bb } : {}) }]
    })
    this.#cache.set(key, { at: this.now(), results })
    if (this.#cache.size > CACHE_MAX) this.#cache.delete(this.#cache.keys().next().value!)
    return { results, cached: false }
  }

  /** At most one upstream request per second across the process; a short queue, then 429. */
  async #pace() {
    if (this.#waiting >= MAX_WAITING) throw new SepareError(429, 'rate_limited', 'Too many address searches at once; try again in a moment', { headers: { 'Retry-After': '2' } })
    const now = this.now()
    const at = Math.max(now, this.#next)
    this.#next = at + MIN_INTERVAL_MS
    if (at > now) {
      this.#waiting++
      try { await this.sleep(at - now) } finally { this.#waiting-- }
    }
  }

  clear() { this.#cache.clear() }
}
