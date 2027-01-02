// The read side: stored search data mapped to documents with the caller's own route index, the views the routes and
// MCP tools answer, and the content corpus for link suggestions. Mapping at read time means a token limited to some
// types never sees documents it may not read, and a renamed page maps to its document at once.
import { createHash, randomUUID } from 'node:crypto'
import { fail } from './errors.js'
import { DEFAULTS, OPPORTUNITY_KINDS, addWeeks, metrics, opportunities, queryInTitle, summarize, change } from './insights.js'
import { corpusBuilder, linkSuggestions, orphans as findOrphans, outgoingLinks } from './content.js'
import { normalizeUrl, originOf } from './urls.js'
import { runningSync, siteKey, stale } from './sync.js'
import { keyOf } from './sync.js'

/** The pages whose words are compared for suggestions. Links are read from every page. */
const MAX_CORPUS = 3000
/** Documents read in one step; a large site is read in steps, with other requests in between. */
const CORPUS_STEP = 500
/** Routes are read in pages of the largest size the core gives (LIST_PAGES × LIST_SIZE per site). */
const LIST_PAGES = 50
const LIST_SIZE = 10_000

/** Settings with defaults: thresholds and the document types the insights cover. */
export function settingsOf(options = {}) {
  const o = options.opportunities ?? {}
  return {
    minImpressions: Number(o.minImpressions) > 0 ? Number(o.minImpressions) : DEFAULTS.minImpressions,
    decayPercent: Number(o.decayPercent) > 0 ? Math.min(95, Number(o.decayPercent)) : DEFAULTS.decayPercent,
    types: Array.isArray(options.types) ? options.types.filter((t) => typeof t === 'string' && t) : [],
  }
}

const covered = (settings, type) => !settings.types.length || settings.types.includes(type)

// ------------------------------------------------------------------ routes and titles

/**
 * The caller's published routes: `{ sites, rows: [{ id, type, lang, url, site }], byUrl, byPath }`. Kept with the caller's
 * view of the content until the next write (TES-1037): every list and the panel of every document ask for it. The address
 * rules are part of the key. Callers read it and never change it.
 */
export function routeMap(ctx) {
  if (!ctx.routes) throw fail(400, 'bad_request', 'This request has no dataset', { hint: 'Pass ?dataset=<name> or use the project default dataset' })
  if (!ctx.content?.memo) return readRoutes(ctx)
  const s = ctx.project?.settings ?? {}
  const rules = createHash('sha1').update(JSON.stringify([s.sites ?? null, s.i18n ?? null])).digest('base64url')
  return ctx.content.memo(`routes:${rules}`, () => readRoutes(ctx), { perspective: 'published' })
}

function readRoutes(ctx) {
  const sites = ctx.routes.sites()
  const rows = []
  for (const s of sites) {
    let offset = 0
    for (let i = 0; i < LIST_PAGES; i++) {
      const page = ctx.routes.list({ site: s.id, limit: LIST_SIZE, offset })
      for (const r of page.items) if (r.id && r.kind !== 'app') rows.push({ id: r.id, type: r.type, lang: r.lang ?? null, url: r.url, path: r.path, site: s.id, home: Array.isArray(r.segments) && !r.segments.length })
      if (page.next === null) break
      offset = page.next
    }
  }
  const byUrl = new Map()
  const byPath = new Map()
  for (const r of rows) {
    const n = normalizeUrl(/^https?:/.test(r.url) ? r.url : `${sites.find((s) => s.id === r.site)?.url ?? 'http://localhost'}${r.path}`)
    if (n && !byUrl.has(n)) byUrl.set(n, r)
    if (r.path && !byPath.has(`${r.site}\u0000${r.path}`)) byPath.set(`${r.site}\u0000${r.path}`, r)
  }
  return { sites, rows, byUrl, byPath }
}

/** Resolve an href from content (absolute, or a path on the site) to a document id. */
export function hrefResolver(map, site) {
  const origin = map.sites.find((s) => s.id === site)?.url ?? map.sites[0]?.url ?? ''
  return (href) => {
    if (typeof href !== 'string' || !href || href.startsWith('#') || href.startsWith('mailto:')) return null
    const abs = href.startsWith('/') ? `${originOf(origin) ?? 'http://localhost'}${href}` : href
    const n = normalizeUrl(abs.replace(/#.*$/, ''))
    return n ? map.byUrl.get(n)?.id ?? null : null
  }
}

/** A label for lists: the text in `lang`, else any language's (a label beats an id). Never used for SEO checks. */
const pickText = (v, lang) => {
  if (typeof v === 'string') return v
  if (v && typeof v === 'object' && !Array.isArray(v)) return (lang && typeof v[lang] === 'string' && v[lang]) || Object.values(v).find((x) => typeof x === 'string' && x.trim()) || null
  return null
}

const filled = (v) => typeof v === 'string' && v.trim() !== ''
const isTextMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !('_type' in v)

/** The project's default language and fallback chains (`{ cs: ['sk'] }`), as the SEO plugin reads them. */
export function languagesOf(ctx) {
  const st = ctx.project?.settings ?? {}
  const fallbacks = st.i18n?.fallbacks
  return { defaultLocale: ctx.project?.defaultLocale ?? st.i18n?.defaultLanguage ?? null, fallbacks: fallbacks && typeof fallbacks === 'object' ? fallbacks : {} }
}

/**
 * TES-426: the SEO plugin's language rule for the texts the heuristics read. A language never borrows another
 * language's text unless its fallback chain says so: `lang`, then its configured fallbacks. A one-value text is the
 * default language's (or the document's own in a one-language document, `_lang`). Returns null when that language has
 * none. `kind: 'title'` reads a document title, whose one value is shared by every language.
 */
export function textIn(value, lang, { defaultLocale = null, fallbacks = {}, oneLanguage = false, kind = 'seo' } = {}) {
  const langs = lang ? [lang, ...(Array.isArray(fallbacks[lang]) ? fallbacks[lang] : [])] : []
  if (isTextMap(value)) {
    for (const l of langs) {
      const v = value[l] ?? value[String(l).split(/[-_]/)[0]]
      if (filled(v)) return v
    }
    return null
  }
  if (!filled(value)) return null
  if (kind === 'title' || oneLanguage || !defaultLocale || !lang || langs.includes(defaultLocale)) return value
  return null
}

/** The fields the SEO plugin takes a page title from, in its order; then the field the type names its documents by. */
const TITLES = ['title', 'name', 'headline', 'heading']
const titleFieldOf = (ctx, doc) => ctx.schema?.titleField?.(doc?._type) ?? null

/** A document's name in a list: the field its type names documents by, else a usual title field, else its id. */
const labelOf = (ctx, doc, lang) => {
  for (const k of [titleFieldOf(ctx, doc), ...TITLES]) { const t = k ? pickText(doc[k], doc._lang ?? lang) : null; if (filled(t)) return t }
  return doc._id
}

/** TES-426: the title search results show for `doc` in `lang`: its SEO title, else its own title, in that language only. */
export function seoTitleIn(ctx, doc, lang) {
  const o = { ...languagesOf(ctx), oneLanguage: typeof doc?._lang === 'string' }
  const l = doc?._lang ?? lang ?? o.defaultLocale
  return textIn(doc?.seo?.metaTitle, l, o) ?? [titleFieldOf(ctx, doc), ...TITLES].map((k) => (k ? textIn(doc?.[k], l, { ...o, kind: 'title' }) : null)).find(filled) ?? ''
}

/** Titles of documents the caller can read: `Map<id, { title, type }>` (labels). */
export function titles(ctx, ids, lang) {
  const out = new Map()
  const list = [...new Set(ids)].filter(Boolean)
  for (let i = 0; i < list.length; i += 500) {
    const docs = ctx.content.query('*[_id in $ids]', { ids: list.slice(i, i + 500) }, 'published') ?? []
    for (const d of docs) out.set(d._id, { type: d._type, title: labelOf(ctx, d, lang) })
  }
  return out
}

// ------------------------------------------------------------------ stored search data

const siteCache = new Map()

/** The stored data of one site, pages included, or null before the first sync. Cached per generation. */
export function loadSite(ctx, siteId) {
  const rec = ctx.store.get(`site:${siteKey(siteId)}`)
  if (!rec) return null
  const key = `${ctx.project.id}\u0000${siteKey(siteId)}\u0000${rec.gen}`
  let hit = siteCache.get(key)
  if (!hit) {
    const pages = []
    for (let n = 0; n < rec.chunks; n++) pages.push(...(ctx.store.get(`pages:${siteKey(siteId)}:${rec.gen}:${n}`) ?? []))
    hit = { rec, pages, byUrl: new Map(pages.map((p) => [p.u, p])) }
    for (const k of siteCache.keys()) if (k.startsWith(`${ctx.project.id}\u0000${siteKey(siteId)}\u0000`)) siteCache.delete(k)
    if (siteCache.size > 50) siteCache.delete(siteCache.keys().next().value)
    siteCache.set(key, hit)
  }
  return hit
}

const queryRows = (q) => (q ?? []).map(([query, clicks, impressions, ps]) => ({ query, clicks, impressions, ctr: impressions ? Math.round((clicks / impressions) * 10000) / 10000 : 0, position: impressions ? Math.round((ps / impressions) * 10) / 10 : null }))

/** The connection and sync state, for every caller with content:read. Admins also get the service account email. */
export function status(ctx) {
  let connected = false, keyError = null, email = null
  try { const k = keyOf(ctx.options); connected = !!k; email = k?.clientEmail ?? null } catch (e) { keyError = { code: e.code, message: e.message, hint: e.hint } }
  const s = ctx.store.get('status') ?? null
  return {
    connected: connected && !keyError,
    keyError,
    email: ctx.can('admin') ? email : undefined,
    running: !!runningSync(ctx.project.id),
    syncedAt: s?.syncedAt ?? null,
    attemptAt: s?.attemptAt ?? null,
    stale: connected ? stale(s) : false,
    error: s?.error ?? null,
    window: s?.window ?? null,
    sites: (s?.sites ?? []).map((x) => ({ site: x.site, url: x.url, properties: x.properties, source: x.source, pages: x.pages, error: x.error })),
    settings: settingsOf(ctx.options),
    ai: !!ctx.llm?.available,
  }
}

/** One document's search performance: per URL (site and language) and in total, with opportunities. */
export function documentPerformance(ctx, id, { map = routeMap(ctx) } = {}) {
  const base = String(id ?? '').replace(/^drafts\./, '')
  const doc = ctx.content.getDocument(`drafts.${base}`) ?? ctx.content.getDocument(base)
  if (!doc) throw fail(404, 'not_found', `No document ${base}`, { hint: 'Check the id; the caller needs content:read for its type' })
  const settings = settingsOf(ctx.options)
  const urls = map.rows.filter((r) => r.id === base)
  const lang = doc._lang ?? ctx.project.defaultLocale
  const pages = urls.map((r) => {
    const n = normalizeUrl(/^https?:/.test(r.url) ? r.url : `${map.sites.find((s) => s.id === r.site)?.url ?? ''}${r.path}`)
    const site = loadSite(ctx, r.site)
    const p = n && site ? site.byUrl.get(n) : null
    if (!p) return { url: r.url, site: r.site, lang: r.lang, synced: !!site, data: false }
    const s = summarize(p.w)
    const queries = queryRows(p.q)
    const top = queries.slice().sort((a, b) => b.impressions - a.impressions)[0]
    const ops = opportunities(s, { topQuery: top?.query, settings })
    // TES-426: the title of this URL's language (its SEO title, else its own title), never another language's.
    const title = seoTitleIn(ctx, doc, r.lang ?? lang)
    if (top && top.impressions >= settings.minImpressions / 2 && title && !queryInTitle(top.query, title)) {
      ops.push({ kind: 'query-not-in-title', title: 'Top query missing from the title', detail: `"${top.query}" brings the most impressions (${top.impressions.toLocaleString('en')}), but the SEO title does not contain it.`, action: `Use "${top.query}" in the SEO title, near the start, if it describes the page.`, potential: 0 })
    }
    return { url: r.url, site: r.site, lang: r.lang, synced: true, data: true, ...s, queries, opportunities: ops }
  })
  const withData = pages.filter((p) => p.data)
  return {
    id: base, type: doc._type,
    published: urls.length > 0,
    covered: covered(settings, doc._type),
    total: withData.length > 1 ? summarize(addWeeks(withData.map((p) => p.trend.map((t) => [t.clicks, t.impressions, (t.position ?? 0) * t.impressions])))) : null,
    pages,
    window: ctx.store.get('status')?.window ?? null,
  }
}

const sortKeys = {
  clicks: (r) => r.current.clicks, impressions: (r) => r.current.impressions, ctr: (r) => r.current.ctr,
  position: (r) => (r.current.position ?? 999), change: (r) => r.current.clicks - r.previous.clicks,
}

const pageRow = (p, settings) => {
  const s = summarize(p.w)
  const top = queryRows(p.q).sort((a, b) => b.impressions - a.impressions)[0]
  return { url: p.u, current: s.current, previous: s.previous, change: s.change, trend: s.trend.map((t) => t.clicks), topQuery: top?.query ?? null, opportunities: opportunities(s, { topQuery: top?.query, settings }) }
}

/** Attach `document: { id, type, title }` to rows the caller can read (others get null). */
function attachDocuments(ctx, rows, map) {
  const ids = rows.map((r) => map.byUrl.get(r.url)?.id).filter(Boolean)
  const t = titles(ctx, ids)
  for (const r of rows) {
    const m = map.byUrl.get(r.url)
    const d = m && t.get(m.id)
    r.document = d ? { id: m.id, type: d.type, title: d.title, lang: m.lang } : null
  }
  return rows
}

const pickSite = (ctx, map, site) => {
  const s = site ? map.sites.find((x) => x.id === site) : map.sites[0]
  if (site && !s) throw fail(404, 'not_found', `No site "${site}" in this project`, { hint: `Sites: ${map.sites.map((x) => x.id || '(default)').join(', ') || 'none'}` })
  return s ?? null
}

const paged = (rows, page, pageSize) => {
  const size = Math.min(100, Math.max(1, Number(pageSize) || 25))
  const p = Math.max(1, Number(page) || 1)
  return { items: rows.slice((p - 1) * size, p * size), page: p, pageSize: size, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / size)) }
}

/** Site totals, the daily series, top queries, top pages and opportunity counts. */
export function siteOverview(ctx, { site, limit = 10 } = {}) {
  const map = routeMap(ctx)
  const s = pickSite(ctx, map, site)
  const data = s ? loadSite(ctx, s.id) : null
  if (!data) return { site: s?.id ?? null, url: s?.url ?? null, synced: false, sites: map.sites.map((x) => ({ id: x.id, url: x.url })) }
  const settings = settingsOf(ctx.options)
  const daily = data.rec.daily ?? []
  const cutoff = data.rec.window.currentStart
  const prevStart = data.rec.window.previousStart
  const cells = (from, to) => daily.filter(([d]) => d >= from && (!to || d < to)).map(([, c, i, ps]) => [c, i, ps])
  const current = metrics(cells(cutoff))
  const previous = metrics(cells(prevStart, cutoff))
  const rows = data.pages.map((p) => pageRow(p, settings))
  const counts = Object.fromEntries(OPPORTUNITY_KINDS.map((k) => [k, rows.filter((r) => r.opportunities.some((o) => o.kind === k)).length]))
  const top = attachDocuments(ctx, rows.slice().sort((a, b) => b.current.clicks - a.current.clicks).slice(0, limit), map)
  return {
    site: s.id, url: s.url, synced: true, syncedAt: data.rec.syncedAt, window: data.rec.window, properties: data.rec.properties,
    sites: map.sites.map((x) => ({ id: x.id, url: x.url })),
    current, previous,
    change: { clicks: change(current.clicks, previous.clicks), impressions: change(current.impressions, previous.impressions) },
    daily: daily.map(([date, clicks, impressions, ps]) => ({ date, clicks, impressions, position: impressions ? Math.round((ps / impressions) * 10) / 10 : null })),
    queries: data.rec.queries.slice(0, limit * 2).map((q) => ({ query: q.q, clicks: q.c, impressions: q.i, ctr: q.i ? Math.round((q.c / q.i) * 10000) / 10000 : 0, position: q.i ? Math.round((q.ps / q.i) * 10) / 10 : null, change: { clicks: change(q.c, q.pc) } })),
    topPages: top,
    pages: data.pages.length, pagesInSearch: data.rec.pageCount,
    opportunities: counts,
  }
}

/** Pages of a site, sorted and filtered, with the documents behind them. */
export function pageList(ctx, { site, sort = 'clicks', order = 'desc', q, page, pageSize, unmapped } = {}) {
  const map = routeMap(ctx)
  const s = pickSite(ctx, map, site)
  const data = s ? loadSite(ctx, s.id) : null
  if (!data) return { synced: false, items: [], page: 1, pageSize: 25, total: 0, pages: 1 }
  if (!sortKeys[sort]) throw fail(400, 'bad_request', `Unknown sort "${sort}"`, { hint: `Sort by ${Object.keys(sortKeys).join(', ')}` })
  const settings = settingsOf(ctx.options)
  const needle = typeof q === 'string' && q.trim() ? q.trim().toLowerCase() : null
  let rows = data.pages.filter((p) => !needle || p.u.toLowerCase().includes(needle) || (p.q ?? []).some(([query]) => query.toLowerCase().includes(needle))).map((p) => pageRow(p, settings))
  if (unmapped !== undefined) rows = rows.filter((r) => (unmapped ? !map.byUrl.has(r.url) : map.byUrl.has(r.url)))
  const k = sortKeys[sort]
  const dir = order === 'asc' ? 1 : -1
  rows.sort((a, b) => (k(a) - k(b)) * dir || b.current.impressions - a.current.impressions)
  const out = paged(rows, page, pageSize)
  attachDocuments(ctx, out.items, map)
  return { synced: true, site: s.id, ...out }
}

/** Opportunities across a site, most potential first. */
export function opportunityList(ctx, { site, kind, page, pageSize } = {}) {
  if (kind && !OPPORTUNITY_KINDS.includes(kind)) throw fail(400, 'bad_request', `Unknown opportunity kind "${kind}"`, { hint: `Kinds: ${OPPORTUNITY_KINDS.join(', ')}` })
  const map = routeMap(ctx)
  const s = pickSite(ctx, map, site)
  const data = s ? loadSite(ctx, s.id) : null
  if (!data) return { synced: false, items: [], page: 1, pageSize: 25, total: 0, pages: 1, counts: {} }
  const settings = settingsOf(ctx.options)
  const all = []
  for (const p of data.pages) {
    const r = pageRow(p, settings)
    for (const o of r.opportunities) all.push({ ...o, url: r.url, current: r.current, previous: r.previous, change: r.change, topQuery: r.topQuery })
  }
  const counts = Object.fromEntries(OPPORTUNITY_KINDS.map((k) => [k, all.filter((o) => o.kind === k).length]))
  const rows = all.filter((o) => !kind || o.kind === kind).sort((a, b) => b.potential - a.potential)
  const out = paged(rows, page, pageSize)
  attachDocuments(ctx, out.items, map)
  return { synced: true, site: s.id, counts, ...out }
}

// ------------------------------------------------------------------ content corpus

const corpusCache = new Map()
const building = new Map()
/**
 * TES-471: the documents all cached corpora may hold together (about 3 MB per 1,000), least recently used first out. A page
 * read for its links only weighs an eighth of one with its words.
 */
export const MAX_CACHED_DOCUMENTS = 4 * MAX_CORPUS
const cachedDocuments = () => { let n = 0; for (const c of corpusCache.values()) n += c.compared + Math.ceil((c.size - c.compared) / 8); return n }
/** For tests: what the corpus cache holds. */
export const corpusCacheStats = () => ({ corpora: corpusCache.size, documents: cachedDocuments() })

/**
 * The corpus of published, routed documents the caller can read, cached in memory until the next publish (a token in
 * ctx.cache, which a publish drops, names the generation) and per set of visible types. It is read as a visitor sees the
 * pages (`visibility: 'public'`): callers with other rights share it, so no private field may weigh in or show as a
 * shared word.
 */
export async function corpusFor(ctx, map = routeMap(ctx)) {
  const settings = settingsOf(ctx.options)
  const rows = map.rows.filter((r) => covered(settings, r.type))
  let gen = ctx.cache.get('corpus-gen')
  if (!gen) { gen = randomUUID(); ctx.cache.set('corpus-gen', gen, { ttl: 86_400 }) }
  const scope = createHash('sha1').update([...new Set(rows.map((r) => r.type))].sort().join(',') + `|${settings.types.join(',')}`).digest('hex').slice(0, 12)
  const key = `${ctx.project.id}\u0000${ctx.dataset?.name}\u0000${scope}\u0000${gen}`
  const hit = corpusCache.get(key)
  if (hit) { corpusCache.delete(key); corpusCache.set(key, hit); return hit } // most recently used last
  // One build for the callers that ask at the same time.
  let run = building.get(key)
  if (!run) { run = readCorpus(ctx, map, rows, key, scope).finally(() => building.delete(key)); building.set(key, run) }
  return run
}

async function readCorpus(ctx, map, rows, key, scope) {
  const byId = new Map()
  for (const r of rows) if (!byId.has(r.id)) byId.set(r.id, r)
  const ids = [...byId.keys()]
  // A path in a page ("/about") is a path of the page's own site.
  const resolvers = new Map(map.sites.map((s) => [s.id, hrefResolver(map, s.id)]))
  const builder = corpusBuilder({ locales: ctx.project.locales ?? [], hrefToId: (href, site) => resolvers.get(site)?.(href) ?? null, compare: MAX_CORPUS })
  for (let i = 0; i < ids.length; i += CORPUS_STEP) {
    for (const doc of ctx.content.query('*[_id in $ids]', { ids: ids.slice(i, i + CORPUS_STEP) }, 'published', { visibility: 'public' }) ?? []) {
      const r = byId.get(doc._id)
      builder.add({ id: doc._id, type: doc._type, lang: doc._lang ?? r.lang ?? null, url: r.url, site: r.site, title: labelOf(ctx, doc, r.lang), home: r.home, doc })
    }
    if (i + CORPUS_STEP < ids.length) await new Promise((r) => setImmediate(r))
  }
  const corpus = builder.done()
  // A page in a published menu (the Menus plugin) has a link from every page that shows the menu.
  corpus.inMenus = new Set(ctx.plugins?.enabled('menus') ? (ctx.content.query('*[_type == "menu" && count(locations) > 0]', {}, 'published') ?? []).flatMap((m) => [...outgoingLinks(m)]) : [])
  for (const k of corpusCache.keys()) if (k.startsWith(`${ctx.project.id}\u0000${ctx.dataset?.name}\u0000${scope}\u0000`)) corpusCache.delete(k)
  corpusCache.set(key, corpus)
  // Bounded by documents, not entries: drop the least recently used corpora (never the one just built).
  while (corpusCache.size > 1 && (corpusCache.size > 20 || cachedDocuments() > MAX_CACHED_DOCUMENTS)) corpusCache.delete(corpusCache.keys().next().value)
  return corpus
}

/** Prominent words and link suggestions for a document (its draft when there is one). */
export async function documentLinks(ctx, id, { limit = 8 } = {}) {
  const base = String(id ?? '').replace(/^drafts\./, '')
  const doc = ctx.content.getDocument(`drafts.${base}`) ?? ctx.content.getDocument(base)
  if (!doc) throw fail(404, 'not_found', `No document ${base}`, { hint: 'Check the id; the caller needs content:read for its type' })
  const map = routeMap(ctx)
  const corpus = await corpusFor(ctx, map)
  const own = map.rows.find((r) => r.id === base)
  const lang = doc._lang ?? own?.lang ?? null
  const r = linkSuggestions(corpus, doc, { id: base, lang, locales: ctx.project.locales ?? [], hrefToId: hrefResolver(map, own?.site ?? map.sites[0]?.id), limit: Math.min(20, Math.max(1, Number(limit) || 8)) })
  const t = titles(ctx, r.inboundFrom)
  return {
    id: base, type: doc._type, published: !!own, url: own?.url ?? null,
    words: r.words, linkTo: r.linkTo, linkFrom: r.linkFrom, linked: r.linked,
    inMenu: corpus.inMenus.has(base), inbound: r.inbound, inboundFrom: r.inboundFrom.map((x) => ({ id: x, type: t.get(x)?.type ?? null, title: t.get(x)?.title ?? x })),
    outbound: r.outbound, corpus: { documents: corpus.compared, truncated: corpus.compared < corpus.size },
  }
}

/** Published pages of a site (default: the first, like the other views) that no other page and no menu links to. */
export async function orphanList(ctx, { site, page, pageSize } = {}) {
  const map = routeMap(ctx)
  const s = pickSite(ctx, map, site)
  const corpus = await corpusFor(ctx, map)
  const rows = findOrphans(corpus).filter((d) => !corpus.inMenus.has(d.id) && d.site === (s?.id ?? null)).map((d) => ({ id: d.id, type: d.type, title: d.title, url: d.url, lang: d.lang ?? null }))
  rows.sort((a, b) => String(a.title).localeCompare(String(b.title)))
  return { ...paged(rows, page, pageSize), corpus: { documents: corpus.size } }
}
