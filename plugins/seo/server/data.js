// Data access for the SEO plugin. Content reads go through ctx.content and the route index through ctx.routes (plugin
// API 2), both with the caller's permissions (private types excluded, custom-role read scopes applied).
import { isLocaleMap } from '../studio/lib/text.js'

/**
 * Core sitemap rows (before plugin hooks) of the published route index: `{ url, id, type, lang, alternates, … }`.
 * Rows whose document the caller cannot read are dropped (custom roles with a type scope); archive rows stay when
 * the caller can read at least one document of that type. Language roots and app routes (no document, no type) are
 * public and stay, so the check lists what sitemap.xml lists.
 */
export function coreRows(ctx, { site, origin } = {}) {
  if (!ctx.routes || !ctx.content) return []
  const rows = ctx.routes.sitemapRows({ site, origin })
  const ids = [...new Set(rows.map((r) => r.id).filter(Boolean))]
  const readable = new Set(ids.length ? (ctx.content.query('*[_id in $ids]{_id}', { ids }, 'published') ?? []).map((d) => d._id) : [])
  const types = new Set(rows.filter((r) => r.id && readable.has(r.id)).map((r) => r.type))
  return rows.filter((r) => (r.id ? readable.has(r.id) : !r.type || types.has(r.type)))
}

/** Is another plugin enabled in this project? (ctx.plugins, plugin API 2.) */
export function pluginEnabled(ctx, name) {
  try { return !!ctx.plugins?.enabled(name) } catch { return false }
}

/**
 * The GEO plugin's AI crawler rules for a site (`GET /plugins/geo/:pid/robots` run in-process with ctx.plugins.call,
 * TES-327), or null when GEO is off or fails: SEO's own robots.txt is still served then.
 */
export async function geoRobots(ctx, site) {
  if (!pluginEnabled(ctx, 'geo')) return null
  try {
    const { data } = await ctx.plugins.call('geo', 'GET', `/${encodeURIComponent(ctx.project.id)}/robots`, { query: { site } })
    return Array.isArray(data?.rules) ? data : null
  } catch (e) {
    ctx.log.warn(`GEO robots rules are left out: ${e?.message ?? e}`)
    return null
  }
}

/** Sites of the project (`settings.sites`) with their URL, plus the routing default when there are none. */
export function sitesOf(ctx) {
  const s = ctx.project.settings ?? {}
  const sites = Array.isArray(s.sites) ? s.sites.filter((x) => x && x.id) : []
  return sites.map((x) => ({ id: x.id, name: x.name ?? x.id, url: typeof x.url === 'string' ? x.url.replace(/\/+$/, '') : '' }))
}

export function originOf(ctx, site) {
  const sites = sitesOf(ctx)
  const hit = (site && sites.find((x) => x.id === site)) || sites[0]
  return hit?.url || ''
}

/** Documents by id (Map). `perspective`: "published" (what is live) or "drafts" (what editors see). */
export function loadDocs(ctx, ids, perspective = 'published') {
  const list = [...new Set(ids.filter(Boolean))]
  if (!list.length) return new Map()
  const docs = ctx.content.query('*[_id in $ids]', { ids: list }, perspective) ?? []
  return new Map(docs.map((d) => [String(d._id).replace(/^drafts\./, ''), d]))
}

/**
 * Image assets by id: `{ url, width, height, alt }`. With `lang` (0.44, TES-421), `alt` is the asset's alt text in that
 * language (`altTextI18n`) when it has one, else its default alt text.
 */
export function loadAssets(ctx, refs, lang) {
  const list = [...new Set(refs.filter(Boolean))]
  if (!list.length) return {}
  const rows = ctx.content.query('*[_id in $ids]{_id, url, altText, altTextI18n, "width": metadata.dimensions.width, "height": metadata.dimensions.height}', { ids: list }, 'published') ?? []
  const altOf = (a) => (lang && a.altTextI18n && typeof a.altTextI18n[lang] === 'string' && a.altTextI18n[lang].trim() ? a.altTextI18n[lang] : a.altText) || ''
  return Object.fromEntries(rows.map((a) => [a._id, { url: a.url, width: a.width, height: a.height, alt: altOf(a) }]))
}

/** The draft of a document if there is one, else the published version (what the editor sees). */
export function currentDoc(ctx, id) {
  const base = String(id).replace(/^drafts\./, '')
  return ctx.content.getDocument(`drafts.${base}`) ?? ctx.content.getDocument(base)
}

/**
 * Focus keyphrases of every document that has one (for the uniqueness check): `{ id, title, keyphrase, lang }`, one
 * row per language of a per-language keyphrase (0.44, TES-421), else one row with the document's `_lang` (or null:
 * any language). `applies(type)` keeps only the types SEO applies to.
 */
export function keyphrases(ctx, seoField, applies) {
  const f = /^[A-Za-z_][A-Za-z0-9_]*$/.test(seoField) ? seoField : 'seo'
  const titleOf = (t, lang) => (typeof t === 'string' ? t : isLocaleMap(t) ? (t[lang] ?? Object.values(t).find((v) => typeof v === 'string')) : undefined)
  return (ctx.content.query(`*[defined(${f}.focusKeyphrase)]{_id, _type, _lang, "title": coalesce(title, name, _id), "keyphrase": ${f}.focusKeyphrase}`, {}, 'drafts') ?? []).filter((r) => !applies || applies(r._type)).flatMap((r) => {
    const id = String(r._id).replace(/^drafts\./, '')
    const rows = isLocaleMap(r.keyphrase) ? Object.entries(r.keyphrase).map(([lang, k]) => ({ lang, k })) : [{ lang: typeof r._lang === 'string' ? r._lang : null, k: r.keyphrase }]
    return rows.filter((x) => typeof x.k === 'string' && x.k.trim()).map((x) => ({ id, title: titleOf(r.title, x.lang) ?? id, keyphrase: x.k, lang: x.lang }))
  })
}

/**
 * The GEO plugin's JSON-LD of a published page (Article, FAQPage, HowTo), or [] when GEO is off or has none.
 * `publisher: 'none'` asks GEO to leave the Article's publisher out: SEO adds its own site identity (TES-354), and GEO
 * would otherwise call SEO back for it (a plugin call loop).
 */
/**
 * 0.44 (TES-414): the Share images plugin's card for a document (`{ covered, url, width, height, mimeType, alt,
 * template, prefer }`), or null when the plugin is off, the type gets no card or the document is not published.
 */
export async function ogCard(ctx, { id, lang, site }) {
  if (!pluginEnabled(ctx, 'og')) return null
  try {
    const { data } = await ctx.plugins.call('og', 'GET', `/${encodeURIComponent(ctx.project.id)}/info`, { query: { id, lang, site } })
    return data?.covered && typeof data.url === 'string' ? data : null
  } catch (e) {
    if (e?.status !== 404) ctx.log.warn(`The share card of ${id} is left out: ${e?.message ?? e}`)
    return null
  }
}

/**
 * TES-742: the Share images plugin's card per document type, as the analysis needs it: type → `{ prefer, template }`,
 * or null for a type without cards. One plugin call per type: `/preview?json=1` plans the card of the document (its
 * draft too, so a draft counts the card it gets once published) without drawing it. Empty when the plugin is off.
 */
export async function ogTypeCards(ctx, docs) {
  const out = new Map()
  if (!pluginEnabled(ctx, 'og')) return out
  for (const d of docs) {
    const type = typeof d?._type === 'string' ? d._type : null
    if (!type || out.has(type)) continue
    out.set(type, null)
    try {
      const { data } = await ctx.plugins.call('og', 'GET', `/${encodeURIComponent(ctx.project.id)}/preview`, { query: { id: String(d._id).replace(/^drafts\./, ''), json: '1' } })
      if (data?.covered) out.set(type, { prefer: data.prefer === 'image' ? 'image' : 'card', template: typeof data.template === 'string' ? data.template : null })
    } catch (e) {
      if (e?.status !== 404 && e?.status !== 422) ctx.log.warn(`The share card of ${type} is left out of the analysis: ${e?.message ?? e}`)
    }
  }
  return out
}

export async function geoJsonLd(ctx, { id, lang, site, publisher }) {
  if (!pluginEnabled(ctx, 'geo')) return []
  try {
    const { data } = await ctx.plugins.call('geo', 'GET', `/${encodeURIComponent(ctx.project.id)}/jsonld`, { query: { id, lang, site, publisher } })
    return Array.isArray(data?.jsonLd) ? data.jsonLd : []
  } catch { return [] } // a page without a URL has no GEO markup
}
