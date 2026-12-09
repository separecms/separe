// HTTP routes under /plugins/seo/. Website-facing routes (meta, site, robots) are public for published content of public
// datasets, like the core route resolver; everything else needs a token or session with content:read.
import { composeRobots, newsSitemapXml, robotsTxt } from '../studio/lib/sitemap.js'
import { SeoError, analyzeDocument, appliesOf, auditSite, newsSitemap, pageMeta, panelContext, robotsOf, settingsCheck, siteMeta, sitemapCheck } from './service.js'
import { REASONS } from '../studio/lib/applies.js'
import { geoRobots, keyphrases } from './data.js'
import { resolveSettings } from '../studio/lib/settings.js'

const num = (v, d) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : d)

// SeoError is a PluginError: the runtime turns it into `{ error: { code, message, hint } }` with its status.
const handle = (fn) => fn

/**
 * Public website routes: published content only for anonymous callers; a private dataset needs a token. Returns a 304
 * response when the caller's ETag still matches (api.cache: Cache-Control from the project's cache settings, ETag
 * over the content version, Cache-Tag), else the context to build the answer with.
 */
function website(api, c) {
  const perspective = c.req.query('perspective') === 'drafts' ? 'drafts' : 'published'
  // Published content of a public dataset is open; drafts and private datasets need content:read (401 for anonymous callers).
  const ctx = api.context(c, { permission: perspective === 'drafts' ? 'content:read' : 'public' })
  return { ctx, perspective, notModified: api.cache(c, ctx, { tags: ['separe:seo'] }) }
}

export function routes(router, api) {

  router.get('/:pid/meta', handle(async (c) => {
    const { ctx, perspective, notModified } = website(api, c)
    if (notModified) return notModified
    const q = c.req.query()
    const explain = q.explain === '1' || q.explain === 'true'
    return c.json(await pageMeta(ctx, { id: q.id, path: q.path, lang: q.lang, site: q.site, url: q.url, perspective, explain }))
  }))
  // TES-354: what a root layout needs (site name, title template, description, sharing and robots defaults,
  // verification codes, WebSite + Organization JSON-LD). Public like /meta; the ETag follows the settings document.
  router.get('/:pid/site', handle((c) => {
    const { ctx, perspective, notModified } = website(api, c)
    if (notModified) return notModified
    const q = c.req.query()
    return c.json(siteMeta(ctx, { site: q.site || undefined, lang: q.lang || undefined, perspective }))
  }))
  // TES-327: with the GEO plugin on, its AI crawler rules join SEO's in the same robots.txt (ctx.plugins.call, declared
  // in the manifest's "calls"). The answer's ETag covers GEO's settings too (api.cache stamps the called plugins).
  const robots = async (c) => {
    const { ctx, notModified } = website(api, c)
    if (notModified) return { notModified }
    const site = c.req.query('site')
    const own = robotsOf(ctx, { site, host: c.req.query('host') || undefined })
    // A site that blocks every crawler gets no AI allow groups.
    return { robots: resolveSettings(ctx.options, site).robots.blockAll ? own : composeRobots(own, await geoRobots(ctx, site)) }
  }
  router.get('/:pid/robots', handle(async (c) => {
    const r = await robots(c)
    return r.notModified ?? c.json(r.robots)
  }))
  router.get('/:pid/robots.txt', handle(async (c) => {
    const r = await robots(c)
    return r.notModified ?? c.body(robotsTxt(r.robots), 200, { 'content-type': 'text/plain; charset=utf-8' })
  }))

  // TES-558: the Google News sitemap of a site (?site=, ?lang=): public like the sitemap; published pages only. The
  // ETag also changes every hour, as pages leave the two-day window without a content change.
  const news = (c) => {
    const ctx = api.context(c, { permission: 'public' })
    const notModified = api.cache(c, ctx, { tags: ['separe:seo', 'separe:seo-news'], extra: new Date().toISOString().slice(0, 13) })
    if (notModified) return { notModified }
    return { result: newsSitemap(ctx, { site: c.req.query('site') || undefined, lang: c.req.query('lang') || undefined }) }
  }
  router.get('/:pid/news-sitemap.xml', handle((c) => {
    const r = news(c)
    return r.notModified ?? c.body(newsSitemapXml(r.result.urls, (e) => e.publicationName), 200, { 'content-type': 'application/xml; charset=utf-8' })
  }))
  router.get('/:pid/news-sitemap', handle((c) => {
    const r = news(c)
    return r.notModified ?? c.json(r.result)
  }))

  router.get('/:pid/analyze', handle(async (c) => {
    const ctx = api.context(c)
    const q = c.req.query()
    if (!q.id) throw new SeoError(400, 'bad_request', 'Pass ?id=<document id>')
    return c.json(await analyzeDocument(ctx, { id: q.id, locale: q.locale, site: q.site }))
  }))
  router.get('/:pid/context', handle(async (c) => {
    const ctx = api.context(c)
    const q = c.req.query()
    if (!q.id) throw new SeoError(400, 'bad_request', 'Pass ?id=<document id>')
    return c.json(await panelContext(ctx, { id: q.id, locale: q.locale, site: q.site }))
  }))
  router.get('/:pid/keyphrases', handle((c) => {
    const ctx = api.context(c)
    return c.json({ keyphrases: keyphrases(ctx, resolveSettings(ctx.options).seoField, appliesOf(ctx).applies) })
  }))
  router.get('/:pid/audit', handle(async (c) => {
    const ctx = api.context(c)
    const q = c.req.query()
    return c.json(await auditSite(ctx, { type: q.type, site: q.site, lang: q.lang || undefined, limit: num(q.limit, 200) }))
  }))
  router.get('/:pid/sitemap/check', handle((c) => {
    const ctx = api.context(c)
    const q = c.req.query()
    return c.json(sitemapCheck(ctx, { site: q.site, offset: num(q.offset, 0), limit: Math.min(num(q.limit, 200), 5000) }))
  }))
  router.get('/:pid/settings/check', handle((c) => {
    const q = c.req.query()
    return c.json(settingsCheck(api.context(c), { site: q.site || undefined, lang: q.lang || undefined }))
  }))
  // The applies-to list: which document types the SEO features cover, and why.
  router.get('/:pid/types', handle((c) => {
    const ctx = api.context(c)
    return c.json({ types: appliesOf(ctx).rows, reasons: REASONS })
  }))
}
