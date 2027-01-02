// Data access for the SEO plugin. Content reads go through ctx.content and the route index through ctx.routes (plugin
// API 2), both with the caller's permissions (private types excluded, custom-role read scopes applied).
import { pageJsonLdFor } from '../ai/engine.js'
import { cardInfo, cardPlan, pageCardPlan } from '../cards/plan.js'
import { isLocaleMap } from '../studio/lib/text.js'

/** Up to this many ids, a lookup by id each (`_id == $id` reads one document) is cheaper than `_id in $ids`, which reads the dataset. */
const FEW = 40
/** Bytes of ids per query: a query parameter holds at most 64 KB (`param_too_large`), about 1,600 ids of the usual 36 characters. */
const PARAM_BYTES = 60_000

/** The documents with these ids (`projection` as in GROQ, `{_id}`), whatever their number: a large site has more than one query takes. */
export function byIds(ctx, projection, ids, perspective, opts) {
  const list = [...new Set(ids.filter(Boolean))]
  if (list.length <= FEW) return list.flatMap((id) => ctx.content.query(`*[_id == $id]${projection}`, { id }, perspective, opts) ?? [])
  const out = []
  for (let i = 0; i < list.length;) {
    const part = []
    for (let bytes = 2; i < list.length; i++) {
      bytes += Buffer.byteLength(list[i]) + 3
      if (part.length && bytes > PARAM_BYTES) break
      part.push(list[i])
    }
    for (const d of ctx.content.query(`*[_id in $ids]${projection}`, { ids: part }, perspective, opts) ?? []) out.push(d)
  }
  return out
}

/**
 * Core sitemap rows (before plugin hooks) of the published route index: `{ url, id, type, lang, alternates, … }`.
 * Rows whose document the caller cannot read are dropped (custom roles with a type scope); archive rows stay when
 * the caller can read at least one document of that type. Language roots and app routes (no document, no type) are
 * public and stay, so the check lists what sitemap.xml lists.
 */
export function coreRows(ctx, { site, origin } = {}) {
  if (!ctx.routes || !ctx.content) return []
  const rows = ctx.routes.sitemapRows({ site, origin })
  const readable = new Set(byIds(ctx, '{_id}', rows.map((r) => r.id), 'published').map((d) => d._id))
  const types = new Set(rows.filter((r) => r.id && readable.has(r.id)).map((r) => r.type))
  return rows.filter((r) => (r.id ? readable.has(r.id) : !r.type || types.has(r.type)))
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

/** Published content is read as a visitor sees it, whoever asks: a website puts what it gets here into its pages. */
const asPublic = (perspective) => (perspective === 'published' ? { visibility: 'public' } : {})

/** Documents by id (Map). `perspective`: "published" (what is live and public) or "drafts" (what editors see). */
export function loadDocs(ctx, ids, perspective = 'published') {
  return new Map(byIds(ctx, '', ids, perspective, asPublic(perspective)).map((d) => [String(d._id).replace(/^drafts\./, ''), d]))
}

/**
 * Image assets by id: `{ url, width, height, alt }`. With `lang` (0.44, TES-421), `alt` is the asset's alt text in that
 * language (`altTextI18n`) when it has one, else its default alt text.
 */
export function loadAssets(ctx, refs, lang) {
  const rows = byIds(ctx, '{_id, url, altText, altTextI18n, "width": metadata.dimensions.width, "height": metadata.dimensions.height, crop, hotspot}', refs, 'published', asPublic('published'))
  const altOf = (a) => (lang && a.altTextI18n && typeof a.altTextI18n[lang] === 'string' && a.altTextI18n[lang].trim() ? a.altTextI18n[lang] : a.altText) || ''
  return Object.fromEntries(rows.map((a) => [a._id, { url: a.url, width: a.width, height: a.height, alt: altOf(a), ...(a.crop ? { crop: a.crop } : {}), ...(a.hotspot ? { hotspot: a.hotspot } : {}) }]))
}

/**
 * Why the metadata of this dataset names no picture, or null. A network fetches a picture without a token, and the files
 * and cards of a private dataset answer 401 or 403 then: a broken picture is worse than none.
 */
export const noPicture = (ctx) => (ctx.dataset?.visibility === 'private' ? {
  reason: 'private_dataset', message: `The dataset ${ctx.dataset.name} is private, so its pages name no share picture`,
  hint: 'Networks fetch pictures without a token. Publish the pages from a public dataset to give them one.',
} : null)

/** The draft of a document if there is one, else the published version (what the editor sees). */
export function currentDoc(ctx, id) {
  const base = String(id).replace(/^drafts\./, '')
  return ctx.content.getDocument(`drafts.${base}`) ?? ctx.content.getDocument(base)
}

/**
 * Focus keyphrases of every document that has one (for the uniqueness check): `{ id, title, keyphrase, lang }`, one
 * row per language of a per-language keyphrase (0.44, TES-421), else one row with the document's `_lang` (or null:
 * any language). `applies(type)` keeps only the types SEO applies to. Ordered by document id.
 *
 * TES-757, the keyphrase index. Every analysis (the panel, seo_audit) and every site audit needs the keyphrases of all
 * other documents; one query for them walks every document of the dataset, each time. Instead:
 *  - The index lives with the caller's view of the dataset (`ctx.content.memo`, drafts perspective: what the editor
 *    sees). A view is one reader scope and one version of the content, so a reader never gets keyphrases (or titles)
 *    of documents it cannot read, and the index is never older than the content.
 *  - Its value: base id → `{ type, rows }` for each document that has a keyphrase, the ids in order, and the rows of
 *    all of them (built when first asked for after a change).
 *  - The first read, and a read after a change too large to follow (an import, a bulk write, a dataset copied over),
 *    builds it with the one query. Later writes do not: the core hands over the ids of the documents that changed,
 *    came or left since, and only those are read again, one lookup by id each (more than 256 of them: the one query),
 *    and replaced or dropped. A draft's keyphrase replaces the published one; publishing, unpublishing, discarding a
 *    draft and deleting report the id like any edit.
 *  - `applies` filters the rows on each call, so a change of the covered types needs no new index; the field name is
 *    part of the index key.
 * Servers without `ctx.content.memo` read every document each time.
 */
export function keyphrases(ctx, seoField, applies) {
  const f = /^[A-Za-z_][A-Za-z0-9_]*$/.test(seoField) ? seoField : 'seo'
  const titleOf = (t, lang) => (typeof t === 'string' ? t : isLocaleMap(t) ? (t[lang] ?? Object.values(t).find((v) => typeof v === 'string')) : undefined)
  const projection = `{_id, _type, _lang, "title": coalesce(title, name, _id), "keyphrase": ${f}.focusKeyphrase}`
  const entryOf = (r) => {
    const id = String(r._id).replace(/^drafts\./, '')
    const rows = isLocaleMap(r.keyphrase) ? Object.entries(r.keyphrase).map(([lang, k]) => ({ lang, k })) : [{ lang: typeof r._lang === 'string' ? r._lang : null, k: r.keyphrase }]
    return { id, type: r._type, rows: rows.filter((x) => typeof x.k === 'string' && x.k.trim()).map((x) => ({ id, title: titleOf(r.title, x.lang) ?? id, keyphrase: x.k, lang: x.lang })) }
  }
  const compute = (prev) => {
    // Past a few hundred changed documents one read of everything is as cheap as a read per document.
    if (prev && prev.changed.length > 256) prev = undefined
    const byId = prev ? prev.value.byId : new Map()
    let ids = prev ? prev.value.ids : null
    if (!prev) {
      for (const r of ctx.content.query(`*[defined(${f}.focusKeyphrase)]${projection}`, {}, 'drafts') ?? []) {
        const e = entryOf(r)
        if (e.rows.length) byId.set(e.id, e)
      }
      ids = [...byId.keys()].sort()
    } else {
      // Updated in place: the core passes the same value and ids again if this throws, and replaying them is harmless.
      const changed = new Set(prev.changed.map((id) => String(id).replace(/^drafts\./, '')))
      for (const id of changed) byId.delete(id)
      const list = [...changed]
      // One lookup by id each (`_id == $id` reads one document; `_id in $ids` would scan the dataset).
      for (const id of list) {
        const r = ctx.content.query(`*[_id == $id && defined(${f}.focusKeyphrase)][0]${projection}`, { id }, 'drafts')
        if (!r) continue
        const e = entryOf(r)
        if (e.rows.length) byId.set(e.id, e)
      }
      // The order: the ids that stay, merged with the changed ones that have a keyphrase now.
      const kept = ids.filter((id) => !changed.has(id))
      const fresh = list.filter((id) => byId.has(id)).sort()
      ids = []
      let j = 0
      for (const id of kept) { while (j < fresh.length && fresh[j] < id) ids.push(fresh[j++]); ids.push(id) }
      while (j < fresh.length) ids.push(fresh[j++])
    }
    return { byId, ids, rows: undefined }
  }
  const index = ctx.content.memo ? ctx.content.memo(`keyphrases:${f}`, compute) : compute()
  if (!applies) return (index.rows ??= index.ids.flatMap((id) => index.byId.get(id).rows)).slice()
  const out = []
  for (const id of index.ids) { const e = index.byId.get(id); if (applies(e.type)) out.push(...e.rows) }
  return out
}

/** How two keyphrases are compared: without case and the spaces around them. */
const sameKeyphrase = (k) => k.trim().toLowerCase()

/**
 * TES-1020: the other documents whose focus keyphrase is one of `wanted` (the rows of keyphrases(), at most 200): what the
 * analysis of one document needs, so the whole list stays on the server.
 */
export function keyphraseUses(ctx, seoField, applies, { id, wanted }) {
  const asked = new Set(wanted.filter((k) => typeof k === 'string' && k.trim()).map(sameKeyphrase))
  return asked.size ? keyphrases(ctx, seoField, applies).filter((k) => k.id !== id && asked.has(sameKeyphrase(k.keyphrase))).slice(0, 200) : []
}

/**
 * 0.44 (TES-414): the generated share card of a document (`{ covered, url, width, height, mimeType, alt, template,
 * prefer }`), or null when the images part is off, the type gets no card, the dataset is private or the document does
 * not exist in `perspective` (published by default; `drafts`: the card it gets once it is published).
 */
export function shareCard(ctx, { id, lang, site, perspective = 'published' }) {
  if (!ctx.parts.images) return null
  try {
    const data = cardInfo(ctx, cardPlan(ctx, { id, perspective, lang: lang || undefined, site: site || undefined }))
    return data.covered && typeof data.url === 'string' ? data : null
  } catch (e) {
    if (e?.status !== 404) ctx.log.warn(`The share card of ${id} is left out: ${e?.message ?? e}`)
    return null
  }
}

/**
 * The card of a page that is no document (`page`: `archive:<type>`, `app:</path>` or `start`), from its metadata, or null
 * when the images part is off, the page is not listed (`cardPages`) or the dataset is private.
 */
export function pageCard(ctx, page, meta) {
  if (!ctx.parts.images || !(ctx.options?.cardPages ?? []).some((p) => p?.page === page)) return null
  const data = cardInfo(ctx, pageCardPlan(ctx, { page, title: meta.openGraph.title, subtitle: meta.openGraph.description, lang: meta.locale, site: meta.site ?? undefined }))
  return data.covered && typeof data.url === 'string' ? data : null
}

/**
 * TES-742: the share card per document type, as the analysis needs it: type → `{ prefer, template }`, or null for a
 * type without cards. The card of one document per type is planned (its draft too, so a draft counts the card it gets
 * once published), not drawn. Empty while the images part is off.
 */
export function typeCards(ctx, docs) {
  const out = new Map()
  if (!ctx.parts.images) return out
  for (const d of docs) {
    const type = typeof d?._type === 'string' ? d._type : null
    if (!type || out.has(type)) continue
    out.set(type, null)
    try {
      const plan = cardPlan(ctx, { id: String(d._id).replace(/^drafts\./, ''), perspective: 'drafts' })
      if (plan.reason === 'private_type') continue
      const data = cardInfo(ctx, plan)
      if (data.covered) out.set(type, { prefer: data.prefer === 'image' ? 'image' : 'card', template: typeof data.template === 'string' ? data.template : null })
    } catch (e) {
      if (e?.status !== 404) ctx.log.warn(`The share card of ${type} is left out of the analysis: ${e?.message ?? e}`)
    }
  }
  return out
}

/**
 * The Article, FAQPage and HowTo markup of a published page, or [] while the ai part is off or the page has no URL. The
 * publisher is left out: the page's metadata adds the site identity itself (TES-354).
 */
export function answerJsonLd(ctx, { id, lang, site }) {
  if (!ctx.parts.ai) return []
  try { return pageJsonLdFor(ctx, { id, lang: lang || undefined, site: site || undefined }).jsonLd } catch { return [] }
}
