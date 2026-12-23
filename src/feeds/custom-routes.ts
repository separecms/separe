// 0.100 (TES-656): the routes of custom feeds, registered by src/server/routes/feeds.ts (which owns the reader, the
// cache headers and the module switch):
//   GET /p/:pid/:ver/feeds/:dataset/custom/<name>.<xml|json|csv>   ?site=&lang=
//   GET /p/:pid/:ver/feeds/:dataset/at/feeds/<name>.<ext>          the website path (served by the feeds route's at/*)
// Public for public datasets like every feed: ETag, Last-Modified, 304, Cache-Tag; a private dataset needs content:read.
import type { Context } from 'hono'
import type { App } from '../server/context.ts'
import type { Env, Http } from '../server/routes/shared.ts'
import type { FeedRequest } from './service.ts'
import { SepareError } from '../lib/errors.ts'
import { CUSTOM_FORMATS, CUSTOM_MIME, type CustomFormat } from './custom-config.ts'
import { customAtPath, customFeeds, type CustomCatalog, type CustomFeedSpec } from './custom.ts'

type Reader = FeedRequest & { cacheable: boolean }
export interface FeedRouteKit {
  reader(c: Context<Env>): Reader
  cacheHeaders(c: Context<Env>, r: Reader, stamp: string, extra: unknown, types?: string[]): Response | null
}

const notFound = (cat: CustomCatalog, what: string) => {
  const on = [...new Set(cat.feeds.map((f) => f.name))]
  return new SepareError(404, 'feed_not_found', `No custom feed ${what}`, {
    details: { site: cat.site, custom: on },
    hint: on.length ? `Custom feeds of this site: ${on.join(', ')} (…/feeds/<dataset>/custom/<name>.<xml|json|csv>)` : 'This site has no custom feeds: define one in Settings › Feeds › Custom feeds (MCP update_settings { section: "feeds", value: { custom: { "<name>": { type, fields } } } }) or with options.customFeeds in the schema',
  })
}

async function serve(c: Context<Env>, app: App, kit: FeedRouteKit, r: Reader, cat: CustomCatalog, stamp: string, feed: CustomFeedSpec, format: CustomFormat) {
  if (!feed.state.formats.includes(format)) throw new SepareError(404, 'feed_not_found', `The custom feed "${feed.name}" is not served as ${format}`, { hint: `Its formats: ${feed.state.formats.join(', ')}` })
  const hit = kit.cacheHeaders(c, r, stamp, ['custom', feed.key, format], [feed.type])
  if (hit) return hit
  const out = await customFeeds(app).render(r, feed, format)
  if (out.lastModified) {
    const lm = new Date(out.lastModified)
    c.header('Last-Modified', lm.toUTCString())
    const ims = c.req.header('if-modified-since')
    if (ims && !c.req.header('if-none-match') && Math.floor(lm.getTime() / 1000) <= Math.floor(Date.parse(ims) / 1000)) return c.body(null, 304)
  }
  const hub = (await customFeeds(app).catalog(r)).catalog.config.hub
  c.header('Link', [`<${cat.selfUrl(feed, format)}>; rel="self"`, ...(hub ? [`<${hub}>; rel="hub"`] : [])].join(', '))
  if (format === 'csv') c.header('Content-Disposition', `inline; filename="${feed.name}.csv"`)
  return c.body(out.body as Uint8Array<ArrayBuffer>, 200, { 'content-type': `${CUSTOM_MIME[format]}; charset=utf-8` })
}

export function registerCustomFeedRoutes(p: Http, app: App, kit: FeedRouteKit) {
  p.get('/feeds/:dataset/custom/:file', { fromAnywhere: true }, async (c) => {
    const r = kit.reader(c)
    const m = /^([a-z0-9-]+)\.([a-z]+)$/.exec(c.req.param('file'))
    const { custom, index, stamp } = await customFeeds(app).catalog(r)
    if (!m || !(CUSTOM_FORMATS as readonly string[]).includes(m[2])) throw notFound(custom, `at ${c.req.param('file')}: ask for <name>.xml, <name>.json or <name>.csv`)
    const lang = c.req.query('lang')
    const feed = customFeeds(app).find(custom, index, m[1], lang)
    if (!feed) throw notFound(custom, `named "${m[1]}"${lang ? ` in "${lang}"` : ''}`)
    return serve(c, app, kit, r, custom, stamp, feed, m[2] as CustomFormat)
  })
}

/** The custom feed at a website path (`/feeds/products.csv`), or null when none lives there. */
export async function serveCustomAtPath(c: Context<Env>, app: App, kit: FeedRouteKit, r: Reader, path: string): Promise<Response | null> {
  const { custom, index, stamp } = await customFeeds(app).catalog(r)
  const hit = customAtPath(custom, index, path, c.req.query('host'))
  return hit ? serve(c, app, kit, r, custom, stamp, hit.feed, hit.format) : null
}
