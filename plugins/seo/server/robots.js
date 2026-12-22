// The one robots.txt of a website: the site's own rules (the search part), then the AI crawler groups (the ai part).
// GET /plugins/seo/:pid/robots answers Next's MetadataRoute.Robots as JSON, robots.txt the text. Public like /meta.
import { SeoError } from './error.js'
import { website } from './routes.js'
import { robotsOf } from './service.js'
import { robots as aiRules } from '../ai/engine.js'
import { composeRobots, robotsTxt } from '../studio/lib/sitemap.js'
import { resolveSettings } from '../studio/lib/settings.js'

/** The composed rules, or null when both parts are off. `only: 'ai'` leaves the site's own rules out. */
export function siteRobots(ctx, { site, host, origin, only } = {}) {
  const own = ctx.parts.search && only !== 'ai' ? robotsOf(ctx, { site, host }) : null
  // A site that blocks every crawler gets no AI allow groups.
  if (own && resolveSettings(ctx.options, site).robots.blockAll) return own
  const ai = ctx.parts.ai ? aiRules(ctx, { site: site || undefined, origin }).robots : null
  return own && ai ? composeRobots(own, ai) : own ?? ai
}

export function routes(router, api) {
  const answer = (c, text) => {
    const { ctx, notModified } = website(api, c)
    if (notModified) return notModified
    const q = c.req.query()
    const robots = siteRobots(ctx, { site: q.site, host: q.host || undefined, origin: q.origin || undefined, only: q.only })
    if (!robots) throw new SeoError(404, 'plugin_disabled', 'The search and AI visibility parts of SEO are off in this project', 'Turn one on under Settings › Modules & plugins › SEO')
    return text || q.format === 'txt' ? c.body(robotsTxt(robots), 200, { 'content-type': 'text/plain; charset=utf-8' }) : c.json(robots)
  }
  router.get('/:pid/robots', (c) => answer(c, false))
  router.get('/:pid/robots.txt', (c) => answer(c, true))
}
