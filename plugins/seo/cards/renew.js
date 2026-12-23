// A new address on request. Networks keep a picture by its address, so a card that should be fetched again needs one it
// never had. Each request leaves a mark that is never used twice, on one page, one document type, one website or the
// whole project; the marks of a card are part of its hash (plan.js) and of the metadata's ETag (stamp.js). Marks only
// add up, so a card cannot return to an address from before. Nothing is written per page: a website with 5,000 pages is
// one mark, its cards are drawn when somebody asks for them, and a restart in between loses nothing.
import { randomBytes } from 'node:crypto'
import { hash } from './config.js'

const WIDE = 'card-renewals'
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const dataset = (ctx) => ctx.dataset?.name ?? 'production'
/** One key per page: ids can be long, keys cannot. */
const pageKey = (ctx, id) => `card-renewal:${dataset(ctx)}:${hash(String(id), 32)}`
const wide = (ctx) => { try { const v = ctx.store?.get(WIDE); return isObj(v) ? v : {} } catch { return {} } }
const scopeKey = (kind, name) => `${kind}:${name}`

/** The marks that count for a card: `[]` for one nobody ever asked to draw again. */
export function renewalsOf(ctx, { id = null, type = null, site = null, page = null }) {
  const all = wide(ctx)[dataset(ctx)]
  const own = (() => { try { return ctx.store?.get(pageKey(ctx, page ? `page:${page}:${site ?? ''}` : id)) } catch { return null } })()
  const marks = isObj(all) ? [all.all, type && all[scopeKey('type', type)], site && all[scopeKey('site', site)]] : []
  return [...marks, own].filter((x) => typeof x === 'string')
}

/** Leaves a mark on `{ id }` or `{ page, site }` (one page), `{ type }`, `{ site }` or `{ all: true }`. */
export function renew(ctx, { id = null, type = null, site = null, page = null, all = false }) {
  const mark = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
  const stored = wide(ctx)
  const own = { ...(isObj(stored[dataset(ctx)]) ? stored[dataset(ctx)] : {}), last: mark }
  if (page || id) ctx.store.set(pageKey(ctx, page ? `page:${page}:${site ?? ''}` : id), mark)
  else own[all ? 'all' : type ? scopeKey('type', type) : scopeKey('site', site)] = mark
  ctx.store.set(WIDE, { ...stored, [dataset(ctx)]: own })
  return mark
}

/** The latest mark of the dataset, for the metadata's ETag. */
export const lastRenewal = (ctx) => wide(ctx)[dataset(ctx)]?.last ?? null
