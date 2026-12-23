// HTTP routes of the Share images part, under /plugins/seo/. The card and its info are website-facing: public for published content of public
// datasets (a private dataset answers 401 to anonymous callers, like the delivery API). Everything else needs a
// session or token: previews and the overview content:read, regenerating content:publish, settings and fonts admin.
import { SeoError } from '../server/error.js'
import { previewCard, publishedCard } from './draw.js'
import { cardNotes } from './notes.js'
import { overview } from './overview.js'
import { cardInfo, cardPlan, themeOverride } from './plan.js'
import { regenerate } from './redraw.js'
import { installFont } from './settings.js'

const FILE = /^(.+)\.(jpg|jpeg|png)$/

/** A website-facing context: open for a public dataset, content:read for a private one (401 for anonymous callers). */
const website = (api, c, dataset) => api.context(c, { permission: 'public', ...(dataset ? { dataset } : {}) })

/**
 * The cache tags of a card: its document and type too, so a publish, an unpublish and a delete purge it at a CDN that
 * purges by tags (settings.cache.purge). The address of a card is immutable for a year: without them the title of a page
 * somebody took down would stay at the CDN.
 */
const tagsOf = (plan) => ['separe:seo-cards', `type:${plan.type}`, `doc:${plan.id}`]

/** A route that draws: "too many cards" (503) says in a header too when to come back. */
const drawing = (handler) => async (c) => {
  try { return await handler(c) } catch (e) {
    if (e?.code === 'seo_card_busy') c.header('retry-after', String(e.details.retryAfter))
    throw e
  }
}

const bool = (v) => v === '1' || v === 'true'

export function routes(router, api) {
  // The card itself: GET /plugins/seo/:pid/card/:dataset/:id.jpg?v=<hash>. Rendered on the first request, then read from
  // the disk cache. With the current ?v= the answer is immutable for a year; otherwise the project's cache settings apply.
  router.get('/:pid/card/:dataset/:file', drawing(async (c) => {
    const m = FILE.exec(c.req.param('file') ?? '')
    if (!m) throw new SeoError(404, 'not_found', 'Card URLs end in .jpg or .png', 'GET /plugins/seo/<project>/cards/info?id=<document> returns the URL')
    const ctx = website(api, c, c.req.param('dataset'))
    const plan = cardPlan(ctx, { id: m[1], perspective: 'published', site: c.req.query('site') || undefined, lang: c.req.query('lang') || undefined })
    if (!plan.covered) throw new SeoError(404, 'seo_no_card', `Documents of type ${plan.type} have no generated share card (${plan.reason})`, 'Turn cards on for the type: options.og in the schema, or Share images › Types and templates in the Studio (seo_card_types { "types": { "<type>": true } })')
    const notModified = api.cache(c, ctx, { tags: tagsOf(plan), extra: plan.key })
    if (notModified) return notModified
    const { bytes, cached, incomplete } = await publishedCard(ctx, plan)
    c.header('content-type', plan.format === 'png' ? 'image/png' : 'image/jpeg')
    c.header('x-separe-card', incomplete ? 'incomplete' : cached ? 'hit' : 'miss')
    // TES-471: a card drawn without one of its images must not stick in a CDN or a browser; it is drawn again shortly.
    if (incomplete) { c.header('cache-control', 'no-store'); c.header('etag', undefined) }
    else if (c.req.query('v') === plan.key && ctx.actor.kind === 'anonymous') c.header('cache-control', 'public, max-age=31536000, immutable')
    return c.body(bytes)
  }))

  // What a website's <head> needs: url, width, height, mimeType and alt, or covered: false.
  router.get('/:pid/cards/info', (c) => {
    const ctx = website(api, c)
    const q = c.req.query()
    const plan = cardPlan(ctx, { id: q.id, perspective: 'published', site: q.site || undefined, lang: q.lang || undefined })
    const notModified = api.cache(c, ctx, { tags: tagsOf(plan), extra: plan.key })
    return notModified ?? c.json(cardInfo(ctx, plan))
  })

  // A preview as an image (drafts by default, unsaved settings with ?template=, ?theme=<json> and ?siteName=). Never cached on disk.
  router.get('/:pid/cards/preview', drawing(async (c) => {
    const ctx = api.context(c, { permission: 'content:read' })
    const q = c.req.query()
    const plan = cardPlan(ctx, { id: q.id, perspective: q.perspective === 'published' ? 'published' : 'drafts', site: q.site || undefined, lang: q.lang || undefined, template: q.template || undefined, theme: themeOverride(q.theme), siteName: q.siteName ? String(q.siteName).slice(0, 200) : undefined })
    noPrivate(plan)
    if (bool(q.json)) return c.json({ ...cardInfo(ctx, plan), plan: planView(plan), notes: await cardNotes(ctx, plan) })
    const bytes = await previewCard(ctx, plan)
    c.header('content-type', plan.format === 'png' ? 'image/png' : 'image/jpeg')
    c.header('cache-control', 'private, no-store')
    return c.body(bytes)
  }))

  router.get('/:pid/cards/templates', async (c) => c.json(await overview(api.context(c, { permission: 'content:read' }))))

  router.post('/:pid/cards/regenerate', async (c) => {
    const ctx = api.context(c, { permission: 'content:publish' })
    const body = await c.req.json().catch(() => ({}))
    return c.json(await regenerate(ctx, body ?? {}))
  })

  // Install a Google font (admin): download its 400 and 700 files into the dataset's media library; `use` saves it as
  // the heading and/or body font. Only fonts.googleapis.com and fonts.gstatic.com are contacted.
  router.post('/:pid/cards/fonts/google', async (c) => {
    const ctx = api.context(c, { permission: 'admin' })
    const body = await c.req.json().catch(() => ({}))
    return c.json(await installFont(ctx, body ?? {}))
  })

}

/** Private types never get share images, not even a preview. */
export function noPrivate(plan) {
  if (plan.reason === 'private_type') throw new SeoError(422, 'seo_private_type', `${plan.config?.title ?? plan.type} is a private type: private types never get share images`, 'Private documents are never public, so they have nothing to share')
}

/** The parts of a plan agents and the Studio show (values, sources, locks). */
export function planView(plan) {
  return {
    template: { name: plan.template.name, source: plan.template.source }, values: plan.values, image: plan.imageFrom,
    theme: plan.theme, themeSources: plan.themeSources, locked: plan.locked, size: plan.size, format: plan.format,
    mapping: plan.config?.mapping ? Object.fromEntries(Object.entries(plan.config.mapping).map(([k, m]) => [k, m ? { expr: m.expr, source: m.source } : null])) : null,
  }
}

