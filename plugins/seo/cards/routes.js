// HTTP routes of the Share images part, under /plugins/seo/. The card and its info are website-facing: public for published content of public
// datasets (a private dataset answers 401 to anonymous callers, like the delivery API). Everything else needs a
// session or token: previews and the overview content:read, new addresses content:publish, templates, settings and fonts admin.
import { SeoError } from '../server/error.js'
import { previewCard, publishedCard } from './draw.js'
import { cardNotes } from './notes.js'
import { overview } from './overview.js'
import { deleteTemplate, saveTemplate } from './library.js'
import { planPage } from './pages.js'
import { cardInfo, cardPlan, layoutOf, themeOverride } from './plan.js'
import { regenerate } from './redraw.js'
import { installFont, saveCards, triedSettings } from './settings.js'

const FILE = /^(.+)\.(jpg|jpeg|png)$/

/** A website-facing context: open for a public dataset, content:read for a private one (401 for anonymous callers). */
const website = (api, c, dataset) => api.context(c, { permission: 'public', ...(dataset ? { dataset } : {}) })

/**
 * The cache tags of a card: its document and type too, so a publish, an unpublish and a delete purge it at a CDN that
 * purges by tags (settings.cache.purge). The address of a card is immutable for a year: without them the title of a page
 * somebody took down would stay at the CDN.
 */
const tagsOf = (plan) => ['separe:seo-cards', ...(plan.page ? ['separe:seo'] : [`type:${plan.type}`, `doc:${plan.id}`])]

/** A route that draws: "too many cards" (503) says in a header too when to come back. */
const drawing = (handler) => async (c) => {
  try { return await handler(c) } catch (e) {
    if (e?.code === 'seo_card_busy') c.header('retry-after', String(e.details.retryAfter))
    throw e
  }
}

/** The body of a write: a JSON object. */
async function bodyOf(c) {
  const b = await c.req.json().catch(() => null)
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new SeoError(400, 'bad_request', 'Body must be a JSON object')
  return b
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
    if (!plan.covered) throw new SeoError(404, 'seo_no_card', `Documents of type ${plan.type} have no generated share card (${plan.reason})`, 'Turn cards on for the type: options.og in the schema, or Share images › Where cards are made in the Studio (seo_card_types { "types": { "<type>": true } })')
    return send(c, ctx, plan)
  }))

  // The card of a page that is no document: /card-page/<dataset>/archive.jpg?name=post. The website has to have the page,
  // it has to be listed (cardPages), and the texts are its metadata's: the address names a page and says nothing else.
  router.get('/:pid/card-page/:dataset/:file', drawing(async (c) => {
    const m = /^(start|archive|app)\.(jpg|jpeg|png)$/.exec(c.req.param('file') ?? '')
    if (!m) throw new SeoError(404, 'not_found', 'Cards of pages are start.jpg, archive.jpg and app.jpg', 'GET /plugins/seo/<project>/meta?path=/journal returns the URL')
    const ctx = website(api, c, c.req.param('dataset'))
    const page = m[1] === 'start' ? 'start' : `${m[1]}:${c.req.query('name') ?? ''}`
    if (!(ctx.options?.cardPages ?? []).some((p) => p?.page === page)) throw new SeoError(404, 'seo_no_card', 'This page has no generated share card', 'Turn it on under SEO › Share images › Where cards are made (the option cardPages)')
    return send(c, ctx, planPage(ctx, { page, site: c.req.query('site') || undefined, lang: c.req.query('lang') || undefined }))
  }))

  async function send(c, ctx, plan) {
    const notModified = api.cache(c, ctx, { tags: tagsOf(plan), extra: plan.key })
    if (notModified) return notModified
    const { bytes, cached, incomplete } = await publishedCard(ctx, plan)
    c.header('content-type', plan.format === 'png' ? 'image/png' : 'image/jpeg')
    c.header('x-separe-card', incomplete ? 'incomplete' : cached ? 'hit' : 'miss')
    // TES-471: a card drawn without one of its images must not stick in a CDN or a browser; it is drawn again shortly.
    if (incomplete) { c.header('cache-control', 'no-store'); c.header('etag', undefined) }
    else if (c.req.query('v') === plan.key && ctx.actor.kind === 'anonymous') c.header('cache-control', 'public, max-age=31536000, immutable')
    return c.body(bytes)
  }

  // What a website's <head> needs: url, width, height, mimeType and alt, or covered: false.
  router.get('/:pid/cards/info', (c) => {
    const ctx = website(api, c)
    const q = c.req.query()
    const plan = cardPlan(ctx, { id: q.id, perspective: 'published', site: q.site || undefined, lang: q.lang || undefined })
    const notModified = api.cache(c, ctx, { tags: tagsOf(plan), extra: plan.key })
    return notModified ?? c.json(cardInfo(ctx, plan))
  })

  // A preview as an image (drafts by default; ?id= a document or ?page= a page that is no document; unsaved work with ?template=,
  // ?layout=<json>, ?theme=<json>, ?siteName= and ?settings=<json { project, sites }>; ?picture=none draws the document as if it had no picture).
  // Never cached on disk.
  router.get('/:pid/cards/preview', drawing(async (c) => {
    const q = c.req.query()
    const ctx = triedSettings(api.context(c, { permission: 'content:read' }), q.settings)
    const tried = { site: q.site || undefined, lang: q.lang || undefined, template: q.template || undefined, layout: layoutOf(q.layout), theme: themeOverride(q.theme), siteName: q.siteName ? String(q.siteName).slice(0, 200) : undefined, noPicture: q.picture === 'none' }
    const plan = q.page ? planPage(ctx, { page: q.page, ...tried }) : cardPlan(ctx, { id: q.id, perspective: q.perspective === 'published' ? 'published' : 'drafts', ...tried })
    noPrivate(plan)
    if (bool(q.json)) return c.json({ ...cardInfo(ctx, plan), plan: planView(plan), notes: await cardNotes(ctx, plan) })
    const bytes = await previewCard(ctx, plan)
    c.header('content-type', plan.format === 'png' ? 'image/png' : 'image/jpeg')
    c.header('cache-control', 'private, no-store')
    return c.body(bytes)
  }))

  router.get('/:pid/cards/templates', async (c) => c.json(await overview(api.context(c, { permission: 'content:read' }))))

  // A new address for the cards of pages, a type or a website; { dryRun: true } says how many pages change.
  router.post('/:pid/cards/regenerate', async (c) => c.json(await regenerate(api.context(c, { permission: 'content:publish' }), await bodyOf(c))))

  // Templates made in the Studio (admin), one at a time.
  router.put('/:pid/cards/templates/:name', async (c) => { const ctx = api.context(c, { permission: 'admin' }); return c.json(saveTemplate(ctx, { ...await bodyOf(c), name: c.req.param('name') })) })
  router.delete('/:pid/cards/templates/:name', (c) => c.json(deleteTemplate(api.context(c, { permission: 'admin' }), { name: c.req.param('name'), revision: c.req.query('revision') || undefined, dryRun: bool(c.req.query('dryRun')) })))

  // The one save of the Share images page (admin): every setting that changed, on the project and its websites.
  router.put('/:pid/cards/settings', async (c) => { const ctx = api.context(c, { permission: 'admin' }); return c.json(saveCards(ctx, await bodyOf(c))) })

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
    template: { name: plan.template.name, source: plan.template.source }, values: plan.values, image: plan.imageFrom, photo: plan.images.image || null,
    theme: plan.theme, themeSources: plan.themeSources, locked: plan.locked, size: plan.size, format: plan.format,
    mapping: plan.config?.mapping ? Object.fromEntries(Object.entries(plan.config.mapping).map(([k, m]) => [k, m ? { expr: m.expr, source: m.source } : null])) : null,
  }
}

