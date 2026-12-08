// TES-385: the project's map style (settings.map), used by the Studio's map field and its settings preview.
// Default: OpenFreeMap's "liberty" vector style (OpenStreetMap data, no key). A project can set any MapLibre style URL
// (MapTiler, Stadia, a self-hosted one), with `{key}` in the URL replaced by `apiKey` in the browser, an extra
// attribution line and more origins the style loads tiles, glyphs or sprites from. The Studio's CSP allows the style's
// origin and `origins` in connect-src on that project's pages.
import type { ProjectSettings } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { originOf } from '../preview/preview.ts'

export interface MapSettings {
  /** MapLibre style JSON URL; `{key}` is replaced with apiKey. Unset: DEFAULT_MAP_STYLE. */
  style?: string
  /** Extra attribution shown on the map (the style's own sources are credited automatically). */
  attribution?: string
  /** Key for the style provider (MapTiler, Stadia …). Sent to browsers: restrict it to your Studio's origin at the provider. */
  apiKey?: string
  /** More https origins the style loads from (tiles, glyphs, sprites on another host than the style). */
  origins?: string[]
}

export const DEFAULT_MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty'
/** Always allowed in the Studio's connect-src: the default style's host (style, tiles, glyphs and sprites). */
export const DEFAULT_MAP_ORIGINS = ['https://tiles.openfreemap.org']
const KEYS = ['style', 'attribution', 'apiKey', 'origins']
const MAX_ORIGINS = 10

const invalid = (message: string) => new SepareError(400, 'invalid_map_settings', message, {
  hint: 'settings.map is { style?: "https://…/style.json?key={key}", attribution?, apiKey?, origins?: ["https://tiles.example.com"] }; null resets to the default (OpenFreeMap)',
})

/** Validates settings.map (null clears it). Empty strings drop a key. */
export function checkMapSettings(v: unknown): MapSettings | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (!isObj(v)) throw invalid('settings.map must be an object')
  const unknown = Object.keys(v).filter((k) => !KEYS.includes(k))
  if (unknown.length) throw invalid(`Unknown settings.map field: ${unknown.join(', ')} (allowed: ${KEYS.join(', ')})`)
  const out: MapSettings = {}
  const str = (k: string, max: number): string | undefined => {
    const x = v[k]
    if (x === undefined || x === null || x === '') return undefined
    if (typeof x !== 'string' || x.length > max) throw invalid(`settings.map.${k} must be a string of at most ${max} characters`)
    return x.trim() || undefined
  }
  const style = str('style', 2048)
  if (style) {
    if (!/^https:\/\//i.test(style) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(style)) throw invalid('settings.map.style must be an https URL of a MapLibre style JSON (http only for localhost)')
    if (!originOf(style.replace(/\{key\}/g, 'k'))) throw invalid('settings.map.style is not a valid URL')
    out.style = style
  }
  const attribution = str('attribution', 500)
  if (attribution) out.attribution = attribution
  const apiKey = str('apiKey', 512)
  if (apiKey) {
    if (/[\s"'<>]/.test(apiKey)) throw invalid('settings.map.apiKey must not contain spaces or quotes')
    out.apiKey = apiKey
  }
  if (v.origins !== undefined && v.origins !== null) {
    if (!Array.isArray(v.origins) || v.origins.length > MAX_ORIGINS) throw invalid(`settings.map.origins must be a list of at most ${MAX_ORIGINS} https origins`)
    const origins = v.origins.map((o) => {
      const origin = originOf(o)
      if (!origin || !/^https:/.test(origin)) throw invalid(`settings.map.origins: ${JSON.stringify(o)} is not an https origin`)
      return origin
    })
    if (origins.length) out.origins = [...new Set(origins)]
  }
  return out
}

/** The origins the Studio's map loads from in this project: the default style's host, the project's style and its extra origins. */
export function mapOrigins(s: Pick<ProjectSettings, 'map'> | undefined): string[] {
  const out = new Set(DEFAULT_MAP_ORIGINS)
  const style = s?.map?.style ? originOf(s.map.style.replace(/\{key\}/g, 'k')) : null
  if (style) out.add(style)
  for (const o of s?.map?.origins ?? []) out.add(o)
  return [...out]
}

/** Adds map origins to a Studio CSP's connect-src (MapLibre fetches styles, tiles, glyphs and sprites). Plain origins only. */
export function addMapOriginsToCsp(csp: string, origins: string[]): string {
  const safe = [...new Set(origins)].filter((o) => /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(o) || /^https?:\/\/\[[0-9a-fA-F:]+\](?::\d{1,5})?$/.test(o))
  if (!safe.length) return csp
  return csp.replace(/(connect-src [^;]*)/, `$1 ${safe.join(' ')}`)
}
