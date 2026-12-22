// TES-765: keep the administration out of search engines, and choose whether the media may be found. A Separe server
// is the CMS; the website people should find runs elsewhere and links to its media. What a path gets:
//
//   the administration (the Studio, the APIs, MCP, OAuth, sign-in and setup, signed private files: every non-public
//   route group of ROUTE_PREFIXES)    always X-Robots-Tag: noindex, nofollow, and Disallow in robots.txt. Not a setting.
//   public images, thumbs and share cards (/images/, /thumbs/, /plugins/seo/<project>/card/)
//                                     crawlable and indexable: no header (websites use them as og:image and in pages)
//   public files (/files/)            crawlable, X-Robots-Tag: noindex (documents such as PDFs stay out of results)
//   anything else (plugin routes, preview links, llms.txt, errors of unknown paths)
//                                     crawlable, X-Robots-Tag: noindex, nofollow
//
// One instance setting, stored in `meta` (Server admin › Site address › Search engines, GET/PATCH /v1/instance/search-engines,
// update_settings { scope: "instance", section: "searchEngines" }), never an environment variable:
//
//   { hideMedia: false }  the default, as above
//   { hideMedia: true }   images, thumbs and share cards get noindex too; they stay crawlable, so link previews (whose
//                         crawlers obey robots.txt and fetch og:image) keep working
//
// robots.txt is the same in both modes and never blocks a public path. The middleware answers it on every host (the
// CMS, media hosts, project hosts) and adds the header after the response exists, so errors, redirects and the
// Studio's files get it too. A route's own X-Robots-Tag (preview links, calendar feeds) keeps its directives: the
// answer has both, never fewer.
import type { Context, MiddlewareHandler } from 'hono'
import type { App } from './context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { ROUTE_PREFIXES } from '../firewall/classify.ts'

export const SEARCH_ENGINES_KEY = 'instance.searchEngines'
export const ROBOTS_TAG = 'noindex, nofollow'

export interface SearchEngineSettings {
  /** Images, thumbs and share cards get noindex too (default false: search engines may index them). */
  hideMedia: boolean
}
export const DEFAULT_SEARCH_ENGINES: SearchEngineSettings = { hideMedia: false }

/** Route groups crawlers may fetch: the media and everything outside the administration. */
const PUBLIC_GROUPS = new Set<string>(['assets', 'other'])
/** The administration: the non-public route groups and the signed private files ("/v1/" covers "/v1/auth/"). */
const ADMINISTRATION = ((all: string[]) => all.filter((p) => !all.some((q) => q !== p && q.endsWith('/') && p.startsWith(q))))(
  ROUTE_PREFIXES.filter((r) => r.private || !PUBLIC_GROUPS.has(r.group)).map((r) => r.prefix))
/** Public media files (the asset groups' public prefixes: /images/, /thumbs/, /files/). */
const ASSETS = ROUTE_PREFIXES.filter((r) => r.group === 'assets' && !r.private).map((r) => r.prefix)
/** Documents: public, crawlable, never in search results. */
const FILES = '/files/'
/** The share cards of the SEO plugin (og:image of the websites' pages), at their address before 0.214 too. */
const SHARE_CARD = /^\/plugins\/(seo|og)\/[^/]+\/card\//
const SHARE_CARDS = '/plugins/seo/<project>/card/'
/** Plugin routes: website-facing (share cards and the like) or behind their own permission checks. */
const PLUGINS = '/plugins/'
/** Images, thumbs and share cards: what "Hide media from search engines" covers. */
const MEDIA = ASSETS.filter((p) => p !== FILES)

/** A prefix without a trailing slash matches itself and what is below it: "/mcp" matches /mcp and /mcp/x, not /mcpx. */
const under = (path: string, prefixes: readonly string[]) => prefixes.some((p) => p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(`${p}/`))

const invalid = (field: string, message: string) => new SepareError(422, 'invalid_search_engine_settings', message, {
  details: { field }, hint: 'One setting: hideMedia (true adds noindex to images, thumbs and share cards; the administration is always hidden). Example: { "hideMedia": true }',
})

/** The setting in effect (the default where nothing is stored). */
export function searchEngineSettings(app: App): SearchEngineSettings {
  const v = app.admin.settings.get<Obj>(SEARCH_ENGINES_KEY)
  return { hideMedia: isObj(v) && v.hideMedia === true }
}

/** /robots.txt: the administration is disallowed, the public paths websites link to are allowed (link previews). */
export function robotsTxt(): string {
  const files = ADMINISTRATION.filter((p) => p.startsWith(FILES))
  const lines = ['User-agent: *', ...files.map((p) => `Disallow: ${p}`), ...[...ASSETS, PLUGINS].map((p) => `Allow: ${p}`),
    ...ADMINISTRATION.filter((p) => !files.includes(p)).map((p) => `Disallow: ${p}`)]
  return `${lines.join('\n')}\n`
}

/** The X-Robots-Tag this server adds to a response for `path`, or null (search engines may index it). */
export function robotsTagFor(s: SearchEngineSettings, path: string): string | null {
  if (under(path, ADMINISTRATION)) return ROBOTS_TAG
  if (under(path, [FILES])) return 'noindex'
  if (under(path, MEDIA) || SHARE_CARD.test(path)) return s.hideMedia ? 'noindex' : null
  return ROBOTS_TAG
}

/** Both sets of directives, each once ("noindex" and "noindex, nofollow" → "noindex, nofollow"). */
export function mergeRobotsTag(own: string | null, add: string): string {
  if (!own) return add
  const seen = new Set(own.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))
  const extra = add.split(',').map((x) => x.trim()).filter((x) => x && !seen.has(x.toLowerCase()))
  return extra.length ? `${own}, ${extra.join(', ')}` : own
}

/** What each kind of path answers under these settings (the Studio page and agents show it). */
function view(s: SearchEngineSettings) {
  return {
    settings: s, default: DEFAULT_SEARCH_ENGINES,
    paths: {
      administration: { prefixes: ADMINISTRATION, header: ROBOTS_TAG, crawlable: false },
      media: { prefixes: [...MEDIA, SHARE_CARDS], header: s.hideMedia ? 'noindex' : null, crawlable: true },
      files: { prefixes: [FILES], header: 'noindex', crawlable: true },
    },
    robotsTxt: robotsTxt(),
  }
}

/** GET /v1/instance/search-engines: the setting, the default, where it comes from, what each kind of path answers and robots.txt. */
export function describeSearchEngines(app: App) {
  return { ...view(searchEngineSettings(app)), source: app.admin.settings.get(SEARCH_ENGINES_KEY) ? 'stored' : 'default' }
}

/** PATCH /v1/instance/search-engines: { hideMedia? }; validated, stored unless dryRun. */
export function updateSearchEngines(app: App, body: unknown, dryRun: boolean) {
  if (!isObj(body)) throw invalid('', 'The search engine settings must be an object')
  const unknown = Object.keys(body).filter((k) => !['hideMedia', 'dryRun'].includes(k))
  if (unknown.length) throw invalid(unknown[0], `Unknown search engine setting "${unknown[0]}"`)
  const cur = searchEngineSettings(app)
  const next: SearchEngineSettings = { ...cur }
  if (body.hideMedia !== undefined) {
    if (typeof body.hideMedia !== 'boolean') throw invalid('hideMedia', 'hideMedia must be true or false')
    next.hideMedia = body.hideMedia
  }
  if (!dryRun) app.admin.settings.set(SEARCH_ENGINES_KEY, next.hideMedia === DEFAULT_SEARCH_ENGINES.hideMedia ? null : next)
  const out = dryRun ? { ...view(next), source: 'preview', dryRun: true } : { ...describeSearchEngines(app), dryRun: false }
  return { ...out, changed: next.hideMedia !== cur.hideMedia }
}

/** The middleware: /robots.txt on every host, and X-Robots-Tag on every response this server sends but the media's. */
export function searchEnginesMiddleware(app: App): MiddlewareHandler {
  return async (c: Context, next) => {
    const path = c.req.path
    if (path === '/robots.txt' && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
      return c.text(robotsTxt(), 200, { 'cache-control': 'public, max-age=300' })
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
