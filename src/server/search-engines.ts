// TES-765: keep the server out of search engines. A Separe server is the CMS (the Studio, the API, MCP, sign-in and
// the media files); the website people should find runs elsewhere. An instance setting (Server admin › Search engines,
// GET/PATCH /v1/instance/search-engines, update_settings { scope: "instance", section: "searchEngines" }), one row of
// `meta`, never an environment variable:
//
//   { noindex: true,  indexMedia: false }  the default: X-Robots-Tag: noindex, nofollow on every response, and
//                                          /robots.txt answers User-agent: * / Disallow: /
//   { noindex: true,  indexMedia: true }   the one exception: the public media files (/images/, /thumbs/, /files/,
//                                          not /files/private/) may be indexed: robots.txt allows them, no header
//   { noindex: false }                     no header and robots.txt allows everything (the Health check warns)
//
// The middleware answers /robots.txt on every host (the CMS, media hosts, project hosts) and adds the header after the
// response exists, so errors, redirects and the Studio's files get it too. A route's own X-Robots-Tag (preview links,
// calendar feeds) keeps its directives: the answer has both, never fewer.
import type { Context, MiddlewareHandler } from 'hono'
import type { App } from './context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'

export const SEARCH_ENGINES_KEY = 'instance.searchEngines'
export const ROBOTS_TAG = 'noindex, nofollow'

export interface SearchEngineSettings {
  /** Ask search engines to stay away: the X-Robots-Tag header and a Disallow-all robots.txt (default true). */
  noindex: boolean
  /** The exception: public media files may be indexed (default false). */
  indexMedia: boolean
}
export const DEFAULT_SEARCH_ENGINES: SearchEngineSettings = { noindex: true, indexMedia: false }

/** Public media files (the asset URLs of /images/, /thumbs/ and /files/; signed private files are not). */
const MEDIA = /^\/(images|thumbs|files)\/(?!private\/)/
const MEDIA_PREFIXES = ['/images/', '/thumbs/', '/files/']

const invalid = (field: string, message: string) => new SepareError(422, 'invalid_search_engine_settings', message, {
  details: { field }, hint: 'Settings: noindex (true keeps the server out of search engines), indexMedia (true lets them index the public media files). Example: { "indexMedia": true }',
})

/** The setting in effect (the defaults where nothing is stored). */
export function searchEngineSettings(app: App): SearchEngineSettings {
  const v = app.admin.settings.get<Obj>(SEARCH_ENGINES_KEY)
  return { noindex: !(isObj(v) && v.noindex === false), indexMedia: isObj(v) && v.indexMedia === true }
}

/** /robots.txt for these settings. */
export function robotsTxt(s: SearchEngineSettings): string {
  if (!s.noindex) return 'User-agent: *\nDisallow:\n'
  if (s.indexMedia) return `User-agent: *\n${MEDIA_PREFIXES.map((p) => `Allow: ${p}\n`).join('')}Disallow: /files/private/\nDisallow: /\n`
  return 'User-agent: *\nDisallow: /\n'
}

/** The X-Robots-Tag this server adds to a response for `path`, or null (indexing allowed there). */
export function robotsTagFor(s: SearchEngineSettings, path: string): string | null {
  if (!s.noindex) return null
  if (s.indexMedia && MEDIA.test(path)) return null
  return ROBOTS_TAG
}

/** Both sets of directives, each once ("noindex" and "noindex, nofollow" → "noindex, nofollow"). */
export function mergeRobotsTag(own: string | null, add: string): string {
  if (!own) return add
  const seen = new Set(own.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))
  const extra = add.split(',').map((x) => x.trim()).filter((x) => x && !seen.has(x.toLowerCase()))
  return extra.length ? `${own}, ${extra.join(', ')}` : own
}

/** GET /v1/instance/search-engines: the setting, the default, where it comes from and the robots.txt it answers. */
export function describeSearchEngines(app: App) {
  const s = searchEngineSettings(app)
  return { settings: s, default: DEFAULT_SEARCH_ENGINES, source: app.admin.settings.get(SEARCH_ENGINES_KEY) ? 'stored' : 'default', header: s.noindex ? ROBOTS_TAG : null, robotsTxt: robotsTxt(s) }
}

/** PATCH /v1/instance/search-engines: { noindex?, indexMedia? }; validated, stored unless dryRun. */
export function updateSearchEngines(app: App, body: unknown, dryRun: boolean) {
  if (!isObj(body)) throw invalid('', 'The search engine settings must be an object')
  const unknown = Object.keys(body).filter((k) => !['noindex', 'indexMedia', 'dryRun'].includes(k))
  if (unknown.length) throw invalid(unknown[0], `Unknown search engine setting "${unknown[0]}"`)
  const cur = searchEngineSettings(app)
  const next: SearchEngineSettings = { ...cur }
  for (const k of ['noindex', 'indexMedia'] as const) {
    if (body[k] === undefined) continue
    if (typeof body[k] !== 'boolean') throw invalid(k, `${k} must be true or false`)
    next[k] = body[k] as boolean
  }
  const isDefault = next.noindex === DEFAULT_SEARCH_ENGINES.noindex && next.indexMedia === DEFAULT_SEARCH_ENGINES.indexMedia
  if (!dryRun) app.admin.settings.set(SEARCH_ENGINES_KEY, isDefault ? null : next)
  const view = dryRun ? { settings: next, default: DEFAULT_SEARCH_ENGINES, source: 'preview', header: next.noindex ? ROBOTS_TAG : null, robotsTxt: robotsTxt(next) } : describeSearchEngines(app)
  return { ...view, ...(dryRun ? { dryRun: true } : {}), changed: next.noindex !== cur.noindex || next.indexMedia !== cur.indexMedia }
}

/** The middleware: /robots.txt on every host, and X-Robots-Tag on every response this server sends. */
export function searchEnginesMiddleware(app: App): MiddlewareHandler {
  return async (c: Context, next) => {
    const path = c.req.path
    if (path === '/robots.txt' && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
      return c.text(robotsTxt(searchEngineSettings(app)), 200, { 'cache-control': 'public, max-age=300' })
    }
    await next()
    const tag = robotsTagFor(searchEngineSettings(app), path)
    if (!tag || !c.res) return
    const merged = mergeRobotsTag(c.res.headers.get('x-robots-tag'), tag)
    try { c.res.headers.set('x-robots-tag', merged) } catch {
      // A response with immutable headers (one passed through from fetch): copy it once.
      c.res = new Response(c.res.body, c.res)
      c.res.headers.set('x-robots-tag', merged)
    }
  }
}
