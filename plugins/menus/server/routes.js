// HTTP routes under /plugins/menus/. The location route is website-facing: published menus of a public dataset are
// open, like the core route resolver; drafts and private datasets need content:read. The others are for the Studio.
import { overview, resolveLocation, usage } from './service.js'

export function routes(router, api) {
  // GET /plugins/menus/:pid/location/:name?site=&lang=&dataset=&perspective=drafts
  router.get('/:pid/location/:name', (c) => {
    const perspective = c.req.query('perspective') === 'drafts' ? 'drafts' : 'published'
    const ctx = api.context(c, { permission: perspective === 'drafts' ? 'content:read' : 'public' })
    const notModified = api.cache(c, ctx, { tags: ['type:menu', 'routes'] })
    if (notModified) return notModified
    return c.json(resolveLocation(ctx, { location: c.req.param('name'), site: c.req.query('site') || undefined, lang: c.req.query('lang') || undefined, perspective }))
  })
  // The Studio's Menus page: every site's locations, the menu each shows with its items, and what needs attention.
  router.get('/:pid/locations', (c) => c.json(overview(api.context(c), { site: c.req.query('site') || undefined, trees: true })))
  // The "In menu" badge: the menus that link to a document.
  router.get('/:pid/usage/:id', (c) => c.json(usage(api.context(c), c.req.param('id'))))
}
