// Drawing cards ahead of a visitor (after a publish), and giving cards a new address on request (seo_card_regenerate,
// Redraw in the Studio). Networks keep a picture by its address: only one they never saw makes them fetch it again.
import { SeoError } from '../server/error.js'
import { cardApplies } from '../studio/lib/applies.js'
import { sitesOf } from '../server/data.js'
import { clear } from './cache.js'
import { publishedCard } from './draw.js'
import { planPage } from './pages.js'
import { cardPlan, cardUrl } from './plan.js'
import { renew } from './renew.js'

const MAX_IDS = 500
/** How many cards of a type or a website are drawn right away, the latest pages first; the others when they are asked for. */
const AHEAD = 20

const coveredTypes = (ctx) => cardApplies.appliesRows(ctx.schema?.types?.() ?? [], { options: ctx.options ?? {}, settings: ctx.project.settings ?? {} }).filter((r) => r.on)
const isPublished = (id) => typeof id === 'string' && !id.startsWith('drafts.')

/** The published documents of these types that a website shows (`site`: null for every website): how many, and the latest. */
function pagesOf(ctx, types, site) {
  const where = `_type in $types${site ? ' && (!defined(_sites) || $site in _sites)' : ''}`
  const args = { types, ...(site ? { site } : {}) }
  return { count: ctx.content.query(`count(*[${where}])`, args, 'published') ?? 0, latest: (ctx.content.query(`*[${where}] | order(_updatedAt desc)[0...${AHEAD}]._id`, args, 'published') ?? []).filter(isPublished) }
}

/**
 * Publishing rights decide, type by type: a new address changes what a live page says. A limit on changes counts too:
 * `ids` are the documents, null means every page of the types (or a page that is no document).
 */
function needPublish(ctx, types, ids = null) {
  const no = types.filter((t) => !ctx.can('content:publish', { type: t }))
  if (no.length) throw new SeoError(403, 'forbidden', `You may not publish ${no.slice(0, 5).join(', ')}, so you cannot give those pages a new share image address`, 'Ask somebody who may publish these types')
  if (!ids && !ctx.can('content:publish', { id: '*' })) throw new SeoError(403, 'seo_document_out_of_scope', 'You may change only some documents, so you cannot give all these pages a new share image address', 'Redraw single pages you may change (ids), or ask a project admin')
  const out = (ids ?? []).filter((id) => !ctx.can('content:publish', { id }))
  if (out.length) throw new SeoError(403, 'seo_document_out_of_scope', `${out.slice(0, 5).join(', ')}${out.length > 5 ? ` and ${out.length - 5} more are` : out.length > 1 ? ' are' : ' is'} outside the documents you may change, so you cannot give ${out.length > 1 ? 'them' : 'it'} a new share image address`, 'Leave them out, or ask a project admin')
}

/** Which one kind of target the call names. */
function targetOf(ctx, { ids, type, site, page, all }) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && x).map((x) => x.replace(/^drafts\./, '')))]
  const named = [list.length && 'ids', type && 'type', page && 'page', site && !page && 'site', all === true && 'all'].filter(Boolean)
  if (named.length !== 1) throw new SeoError(400, 'bad_request', named.length ? `Say one of ids, type, page, site and all, not ${named.join(' and ')}` : 'Say which cards to redraw', 'Pass ids, a type, a page, a site, or all: true')
  if (list.length > MAX_IDS) throw new SeoError(400, 'bad_request', `At most ${MAX_IDS} pages in one call`, 'Redraw the type or the website instead')
  if (named[0] === 'site' && !sitesOf(ctx).some((s) => s.id === site)) throw new SeoError(404, 'seo_unknown_site', `Unknown site "${site}"`, `Sites of this project: ${sitesOf(ctx).map((s) => s.id).join(', ') || 'none (use all: true)'}`)
  if (named[0] === 'type' && !coveredTypes(ctx).some((r) => r.type === type)) {
    const known = (ctx.schema?.types?.() ?? []).some((t) => t.name === type && t.type === 'document')
    if (!known) throw new SeoError(404, 'seo_unknown_type', `Unknown document type "${type}"`, 'seo_card_templates lists the document types (types[])')
    throw new SeoError(422, 'seo_no_card', `Documents of type ${type} get no share cards, so there is nothing to redraw`, 'Turn cards on for the type first: seo_card_types { "types": { "<type>": true } }')
  }
  return { kind: named[0], list }
}

/**
 * Give cards an address they never had: the pages in `ids`, one `page` that is no document (with its `site`), or every
 * card of a `type`, a `site` or the project (`all`). `dryRun` says how many pages change. Single pages (up to 20) are drawn
 * before the answer; of a type or a website the latest pages are drawn in the background and the others when somebody asks.
 */
export async function regenerate(ctx, { ids, type, site, page, all = false, dryRun = false } = {}) {
  const { kind, list } = targetOf(ctx, { ids, type, site, page, all })
  if (kind === 'ids' || kind === 'page') {
    const plan = (id) => (kind === 'page' ? planPage(ctx, { page: id, site }) : cardPlan(ctx, { id, perspective: 'published' }))
    const plans = [], skipped = []
    for (const id of kind === 'page' ? [page] : list) {
      try {
        const p = plan(id)
        if (p.covered) plans.push([id, p]); else skipped.push({ id, reason: p.reason })
      } catch (e) { skipped.push({ id, reason: e.code ?? 'error', message: e.message }) }
    }
    needPublish(ctx, [...new Set(plans.map(([, p]) => p.type).filter(Boolean))], kind === 'ids' ? plans.map(([id]) => id) : null)
    if (dryRun) return { dryRun: true, pages: plans.length, render: plans.map(([id, p]) => ({ id, template: p.template.name, url: cardUrl(ctx, p) })), skipped }
    const fresh = plans.map(([id, p]) => {
      renew(ctx, kind === 'page' ? { page: id, site: p.site } : { id })
      return [id, plan(id)]
    })
    clear(ctx.cacheDir, new Set(plans.map(([, p]) => p.key)))
    if (plans.length) {
      ctx.purge(['seo', ...plans.slice(0, 90).map(([id]) => `doc:${id}`)])
      ctx.audit('regenerate', { pages: plans.length, ids: plans.slice(0, 20).map(([id]) => id) })
    }
    const rendered = []
    for (const [id, p] of fresh.slice(0, AHEAD)) rendered.push({ id, template: p.template.name, url: cardUrl(ctx, p), bytes: (await publishedCard(ctx, p, { ahead: true })).bytes.length })
    rendered.push(...fresh.slice(AHEAD).map(([id, p]) => ({ id, template: p.template.name, url: cardUrl(ctx, p) })))
    return { dryRun: false, pages: plans.length, rendered, skipped }
  }
  const types = kind === 'type' ? [type] : coveredTypes(ctx).map((r) => r.type)
  needPublish(ctx, types)
  const { count, latest } = pagesOf(ctx, types, kind === 'site' ? site : null)
  const scope = { ...(kind === 'type' ? { type } : kind === 'site' ? { site } : { all: true }), types }
  if (dryRun) return { dryRun: true, pages: count, ...scope }
  renew(ctx, kind === 'type' ? { type } : kind === 'site' ? { site } : { all: true })
  if (kind === 'all') clear(ctx.cacheDir)
  ctx.purge(['seo', 'seo-cards', ...types.map((t) => `type:${t}`)])
  ctx.audit('regenerate', { pages: count, ...scope })
  // Nobody waits for these: a restart loses only the head start.
  void warm(ctx, latest.map((id) => ({ _id: id })), { max: AHEAD }).catch((e) => ctx.log.warn(`share cards not drawn ahead: ${e.message}`))
  return { dryRun: false, pages: count, ...scope, drawingAhead: latest.length }
}

/** Warm the cards of published documents (onPublish). Quiet: a missing renderer or a failing card is only logged. */
export async function warm(ctx, docs, { max = 20 } = {}) {
  if (ctx.dataset?.visibility === 'private') return 0
  let n = 0
  for (const d of docs.slice(0, max)) {
    if (!d?._id || String(d._id).startsWith('drafts.')) continue
    try {
      const p = cardPlan(ctx, { id: d._id, perspective: 'published' })
      if (!p.covered) continue
      await publishedCard(ctx, p, { ahead: true })
      n++
    } catch (e) {
      if (e?.code === 'seo_renderer_missing') return n
      if (e?.status !== 404) ctx.log.warn(`share card of ${d._id} not rendered: ${e.message}`)
    }
  }
  return n
}
