// The pages of a website that are no document: the archive of a type (/journal), the pages of the app the site lists
// (/search) and the start page of a website without a front page document. The route index and the site settings know
// them; a request can only name one of them, and the texts on the card are the ones of its metadata.
import { SeoError } from '../server/error.js'
import { coreRows, originOf, sitesOf } from '../server/data.js'
import { metaFor, withSiteDefaults } from '../server/service.js'
import { resolveSettings } from '../studio/lib/settings.js'
import { PAGE_KEY } from './config.js'
import { pageCardPlan } from './plan.js'

/** App pages looked at, a website: each needs its own look-up. */
const MAX_APP = 50

/** The pages of one website: `[{ page, kind, type, lang, url, path }]`, one row per language. */
export function pageRows(ctx, site) {
  if (!ctx.routes || !ctx.content) return []
  let app = 0
  const out = []
  for (const r of withSiteDefaults(ctx, resolveSettings(ctx.options, site), site, coreRows(ctx, { site, origin: originOf(ctx, site) })).rows) {
    if (r.id) continue
    let url = null
    try { url = new URL(r.url, 'http://relative.invalid') } catch { continue }
    let page = r.kind === 'root' ? 'start' : r.type ? `archive:${r.type}` : null
    if (!page && r.kind === 'app' && app++ < MAX_APP) { try { page = metaFor(ctx, { path: r.url, site })._page } catch { page = null } }
    if (page && PAGE_KEY.test(page)) out.push({ page, kind: page.split(':')[0], type: r.type || null, lang: r.lang, url: r.url, path: url.pathname })
  }
  return out
}

/** Every such page of the project once, with the address people know it by (the first website's default language). */
export function projectPages(ctx) {
  const sites = sitesOf(ctx)
  const out = new Map()
  for (const site of sites.length ? sites.map((s) => s.id) : [undefined]) {
    const first = (() => { try { return ctx.routes?.site(site)?.defaultLanguage } catch { return null } })()
    for (const r of pageRows(ctx, site)) {
      const known = out.get(r.page)
      if (!known) out.set(r.page, { page: r.page, kind: r.kind, type: r.type, path: r.path, site: site ?? null, lang: r.lang })
      else if (known.site === (site ?? null) && known.lang !== first && r.lang === first) Object.assign(known, { path: r.path, lang: r.lang })
    }
  }
  return [...out.values()]
}

/** The plan of one such page as the website has it; 404 when no website of the project has the page. */
export function planPage(ctx, { page, site, lang, ...tried }) {
  if (typeof page !== 'string' || !PAGE_KEY.test(page)) throw new SeoError(404, 'not_found', 'No such page', 'Pages are "start", "archive:<type>" and "app:</path>"; seo_card_templates lists them (pages[])')
  const sites = sitesOf(ctx)
  const known = sites.find((s) => s.id === site)?.id ?? sites[0]?.id
  const rows = pageRows(ctx, known).filter((r) => r.page === page)
  const def = (() => { try { return ctx.routes?.site(known)?.defaultLanguage } catch { return null } })()
  const row = rows.find((r) => r.lang === lang) ?? rows.find((r) => r.lang === def) ?? rows[0]
  if (!row) throw new SeoError(404, 'not_found', `No website of this project has the page "${page}"`, 'seo_card_templates lists them (pages[])')
  const meta = metaFor(ctx, { path: row.url, ...(known ? { site: known } : {}) })
  return pageCardPlan(ctx, { ...tried, page, title: meta.openGraph.title, subtitle: meta.openGraph.description, lang: meta.locale, site: meta.site ?? undefined })
}
