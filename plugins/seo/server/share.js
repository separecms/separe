// "What does a network get for this page?": the picture a shared link shows, why it is that one, and how the Studio
// shows it. It asks pageMeta(), the function behind /meta, so the document tabs, the Social image field and agents
// (seo_meta) can never disagree with what a website puts into its <head>.
import { noPicture } from './data.js'
import { SeoError } from './error.js'
import { pageMeta } from './service.js'
import { cardInfo, cardPlan } from '../cards/plan.js'
import { noPrivate } from '../cards/routes.js'

/** Which of the places a share picture can come from: `own` (the page's SEO fields), `card`, `document`, `site` or `none`. */
function placeOf(source, field) {
  if (!source) return 'none'
  if (source.level === 'plugin') return 'card'
  if (source.level === 'document') return new RegExp(`(^|\\.)${field}$`).test(String(source.field)) ? 'own' : 'document'
  return 'site'
}

/** The card as the Studio can load it (the session's preview route: a draft's card has no public address yet). */
function cardPreview(ctx, plan) {
  const q = new URLSearchParams({ id: plan.id, perspective: plan.perspective, dataset: ctx.dataset?.name ?? 'production', ...(plan.site ? { site: plan.site } : {}), lang: plan.lang, v: plan.key })
  return `/plugins/seo/${encodeURIComponent(ctx.project.id)}/cards/preview?${q}`
}

/**
 * The picture networks get for a document: its draft (what they get once it is published) or, with `perspective:
 * 'published'`, the live page. `image` and `x` are `{ url, preview, from, label }` or null: `url` is the address in the
 * metadata, `preview` the one the Studio can show. `noPicture`: why a private dataset names none; `problem`: what is
 * wrong with the type's template.
 */
export async function networkPicture(ctx, { id, lang, site, perspective = 'drafts' } = {}) {
  if (!id) throw new SeoError(400, 'bad_request', 'Pass ?id=<document id>')
  let plan = null
  const planFor = (where) => { try { return cardPlan(ctx, { id, perspective, ...where }) } catch (e) { if (e?.status === 404) return null; throw e } }
  if (!ctx.parts.search) return cardOnly(ctx, planFor({ lang, site }), id, perspective)
  const meta = await pageMeta(ctx, { id, lang, site, perspective, explain: true })
  if (ctx.parts.images) plan = planFor({ lang: meta.locale || undefined, site: meta.site ?? site ?? undefined })
  const shown = (url, source, field, facts = {}) => {
    const from = placeOf(source, field)
    return url ? { url, preview: from === 'card' && plan ? cardPreview(ctx, plan) : url, from, label: source?.label ?? null, ...facts } : null
  }
  const { url: og, ...facts } = meta.openGraph.images[0] ?? {}
  return {
    id: meta.id, type: meta.type, lang: meta.locale, site: meta.site, url: meta.canonical ?? meta.url, perspective, title: meta.openGraph.title, description: meta.openGraph.description,
    image: shown(og, meta.sources.ogImage, 'ogImage', facts), x: shown(meta.twitter.images[0], meta.sources.twitterImage, 'twitterImage'), xCard: meta.twitter.card,
    ...(meta.noPicture ? { noPicture: meta.noPicture } : {}), ...(plan?.problem ? { problem: plan.problem } : {}),
  }
}

/** With the search part off a website asks GET /cards/info: the card is the only picture this server names. */
function cardOnly(ctx, plan, id, perspective) {
  if (!plan) throw new SeoError(404, 'not_found', `Document ${id} not found`)
  noPrivate(plan)
  const info = cardInfo(ctx, plan)
  const image = info.url ? { url: info.url, preview: cardPreview(ctx, plan), from: 'card', label: `Share images › ${plan.template.name} template`, width: info.width, height: info.height, type: info.mimeType, alt: info.alt } : null
  const hidden = noPicture(ctx)
  return {
    id: plan.id, type: plan.type, lang: plan.lang, site: plan.site, url: null, perspective, title: plan.values.title, description: plan.values.subtitle,
    image, x: image, xCard: 'summary_large_image', ...(hidden ? { noPicture: hidden } : {}), ...(plan.problem ? { problem: plan.problem } : {}),
  }
}

/** GET /plugins/seo/:pid/share?id=…: what the Studio's previews show (content:read; the draft by default). */
export function routes(router, api) {
  router.get('/:pid/share', async (c) => {
    const ctx = api.context(c, { permission: 'content:read' })
    const q = c.req.query()
    c.header('cache-control', 'private, no-store')
    return c.json(await networkPicture(ctx, { id: q.id, lang: q.lang || undefined, site: q.site || undefined, perspective: q.perspective === 'published' ? 'published' : 'drafts' }))
  })
}
