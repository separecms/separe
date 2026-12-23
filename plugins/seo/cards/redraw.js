// Drawing cards ahead of a visitor: again on request (seo_card_regenerate), and after a publish.
import { SeoError } from '../server/error.js'
import { clear, stats } from './cache.js'
import { publishedCard } from './draw.js'
import { cardPlan, cardUrl } from './plan.js'

/**
 * Drop cached cards and render them again: the documents in `ids`, the published documents of `type`, or (`all`)
 * every file in the cache. `dryRun` lists what would happen. Renders at most `limit` cards (default 50).
 */
export async function regenerate(ctx, { ids, type, all = false, dryRun = false, limit = 50 } = {}) {
  let targets = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string' && x) : []
  const n = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 50))
  if (!targets.length && type) targets = (ctx.content.query(`*[_type == $type] | order(_updatedAt desc)[0...${n}]._id`, { type }, 'published') ?? [])
  if (!targets.length && !all) throw new SeoError(400, 'bad_request', 'Say which cards to regenerate', 'Pass ids, a type, or all: true')
  const plans = []
  const skipped = []
  for (const id of targets.slice(0, n)) {
    try {
      const p = cardPlan(ctx, { id, perspective: 'published' })
      if (p.covered) plans.push(p); else skipped.push({ id, reason: p.reason })
    } catch (e) { skipped.push({ id, reason: e.code ?? 'error', message: e.message }) }
  }
  const cache = stats(ctx.cacheDir)
  if (dryRun) return { dryRun: true, cleared: all ? cache.count : plans.length, render: plans.map((p) => ({ id: p.id, template: p.template.name, url: cardUrl(ctx, p) })), skipped }
  const cleared = clear(ctx.cacheDir, all ? undefined : new Set(plans.map((p) => p.key)))
  const rendered = []
  for (const p of plans) {
    const { bytes } = await publishedCard(ctx, p, { ahead: true })
    rendered.push({ id: p.id, template: p.template.name, bytes: bytes.length, url: cardUrl(ctx, p) })
  }
  ctx.audit('regenerate', { cleared, rendered: rendered.length, all })
  return { dryRun: false, cleared, rendered, skipped }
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
