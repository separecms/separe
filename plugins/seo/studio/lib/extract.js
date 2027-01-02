// Read what the analysis needs out of a document without its schema: the SEO object, title, slug, Portable Text
// (paragraphs, headings, links) and every image. Shared by the server, the Studio and the tests.
import { blockText, isBlock, isLocaleMap, isPortableText, localized, normalizeSpace, seoText } from './text.js'

/**
 * Fields that look like the document's own title or summary when there is no SEO field. `titleField` (extract()), the
 * field the schema names the type's documents by, comes before them, as everywhere in Separe (TES-1020); these are for a
 * document whose title field is empty in the language, and for a caller without a schema.
 */
export const TITLE_KEYS = ['title', 'name', 'headline', 'heading']
const SUMMARY_KEYS = ['excerpt', 'summary', 'description', 'intro', 'lead']
const SKIP = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_key', '_ref', '_weak', '_translationOf', '_lang', '_sites'])

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
export const isImage = (v) => isObj(v) && isObj(v.asset) && typeof (v.asset._ref ?? v.asset._id) === 'string' && /^image-/.test(v.asset._ref ?? v.asset._id)

/** The SEO object of a document: `doc[seoField]`, else the first top-level object that looks like one. */
export function seoOf(doc, seoField = 'seo') {
  if (!isObj(doc)) return {}
  if (isObj(doc[seoField])) return doc[seoField]
  for (const [k, v] of Object.entries(doc)) if (!SKIP.has(k) && isObj(v) && ('metaTitle' in v || 'metaDescription' in v || 'focusKeyphrase' in v)) return v
  return {}
}

/** The path of the SEO object (for patches and issue paths). */
export function seoPathOf(doc, seoField = 'seo') {
  if (!isObj(doc) || isObj(doc[seoField])) return seoField
  for (const [k, v] of Object.entries(doc)) if (!SKIP.has(k) && isObj(v) && ('metaTitle' in v || 'metaDescription' in v || 'focusKeyphrase' in v)) return k
  return seoField
}

/** Robots flags of an SEO object (accepts `noIndex` and `noindex` spellings). */
export function robotsOf(seo) {
  const s = isObj(seo) ? seo : {}
  const r = isObj(s.robots) ? s.robots : {}
  return {
    noIndex: !!(s.noIndex ?? s.noindex ?? r.noIndex ?? r.noindex),
    noFollow: !!(s.noFollow ?? s.nofollow ?? r.noFollow ?? r.nofollow),
    noArchive: !!(r.noArchive ?? s.noArchive),
    noImageIndex: !!(r.noImageIndex ?? s.noImageIndex),
    maxSnippet: typeof r.maxSnippet === 'number' ? r.maxSnippet : undefined,
    maxImagePreview: typeof r.maxImagePreview === 'string' ? r.maxImagePreview : undefined,
    excludeFromSitemap: !!(s.excludeFromSitemap ?? r.excludeFromSitemap),
  }
}

export function firstString(doc, keys, locale) {
  for (const k of keys) {
    const v = localized(doc?.[k], locale)
    if (typeof v === 'string' && v.trim()) return { value: normalizeSpace(v), path: k }
  }
  return { value: '', path: null }
}

/** Where the title of a document is looked for: the type's title field, then the usual ones. */
export const titleKeys = (titleField) => (titleField ? [titleField, ...TITLE_KEYS.filter((k) => k !== titleField)] : TITLE_KEYS)

/** The title of a document in `locale`: `{ value, path }`. */
export const titleOf = (doc, locale, titleField) => firstString(doc, titleKeys(titleField), locale)

/** Slug of the document in `locale` (`slug.current`, a localized slug, or a string). */
export function slugOf(doc, locale) {
  const s = localized(doc?.slug, locale)
  if (typeof s === 'string') return s
  if (isObj(s) && typeof s.current === 'string') return s.current
  return ''
}

/** 0.44 (TES-421): the texts of the `seo` type that are per language in field-level types (flags stay shared). */
export const SEO_TEXTS = ['metaTitle', 'metaDescription', 'focusKeyphrase', 'synonyms', 'canonical', 'ogTitle', 'ogDescription']

/**
 * 0.44 (TES-421): are the SEO texts of documents of this type per language? Yes for the plugin's `seo` type on a
 * field-level type; no in a document-level type (one document per language) or for another object type.
 */
export function seoPerLanguage(typeDef, seoField = 'seo') {
  if (!typeDef || typeDef.i18n === 'document') return false
  const f = (Array.isArray(typeDef.fields) ? typeDef.fields : []).find((x) => x?.name === seoField)
  return f?.type === 'seo'
}

/** The focus keyphrase of a document in `locale`, as extract() reads it. */
export function keyphraseOf(doc, { seoField = 'seo', locale = 'en', defaultLocale, fallbacks } = {}) {
  const seo = seoOf(doc, seoField)
  return str(seoText(seo.focusKeyphrase ?? seo.focusKeyword, { langs: [locale, ...(Array.isArray(fallbacks?.[locale]) ? fallbacks[locale] : [])], defaultLocale, oneLanguage: typeof doc?._lang === 'string' }))
}

/**
 * Everything the analysis reads. `locale` picks field-level localized values. Returns plain data (no functions) so
 * it can be logged or sent to agents.
 *
 * 0.44 (TES-421): the SEO texts are read per language (seoText): `locale`, then its configured `fallbacks`
 * (`{ cs: ['sk'] }`), never another language's text by default; a one-value text counts as the `defaultLocale`'s.
 * `perLanguage` (seoPerLanguage(), else guessed from the value) says whether the texts are stored per language;
 * `seoLocale` is then the locale segment of their paths (`seo.metaTitle.sk`), null otherwise.
 *
 * TES-497: the body is what visitors of `locale` see. A field-level localized value (`{ en: [...], de: [...] }`) is read
 * in `locale`, then its `fallbacks`, then `defaultLocale` (like `separe::locale()`), never all of its languages; and
 * page-builder items that `separe::visible()` drops (`_hidden`, outside their `_visibleFrom`/`_visibleUntil` window at
 * `now`) are skipped. Without a `locale` every language is read (indexes of images and links across languages).
 *
 * `text: false` leaves the texts of the body out (`paragraphs`, `headings`, `text`: most of the work) for a reader that
 * only needs the settings, links and images of many documents. `timed`: an item with a visibility window was met, so the
 * result holds for `now` only.
 *
 * `titleField`: the type's title field by the core's rule (ctx.schema.titleField). A document without text in it takes the
 * usual title fields.
 */
export function extract(doc, { seoField = 'seo', locale: askedLocale, defaultLocale, fallbacks, perLanguage, titleField, text: withText = true, now = Date.now() } = {}) {
  const locale = askedLocale ?? 'en'
  const seo = seoOf(doc, seoField)
  const seoPath = seoPathOf(doc, seoField)
  const oneLanguage = typeof doc?._lang === 'string'
  const chain = [locale, ...(Array.isArray(fallbacks?.[locale]) ? fallbacks[locale] : [])]
  // The languages whose body text a visitor of `locale` reads, in order (null: every language).
  const bodyChain = askedLocale === undefined ? null : [...new Set([...chain, ...(defaultLocale ? [defaultLocale] : [])])]
  const own = (v) => seoText(v, { langs: chain, defaultLocale, oneLanguage })
  const per = !oneLanguage && (perLanguage ?? SEO_TEXTS.some((k) => isLocaleMap(seo[k])))
  const blocks = []
  const images = []
  const links = []
  let timed = false
  const walk = (v, path, inSeo) => {
    // TES-497: one language of a field-level localized value (its key stays in the path: `body.de[0]`).
    if (bodyChain && isLocaleMap(v)) {
      const lang = bodyChain.find((l) => filled(v[l]))
      if (lang === undefined && !Object.keys(v).some((k) => bodyChain.includes(k))) {
        // Not a language map after all (an object whose keys only look like locale ids): read it whole.
      } else {
        if (lang !== undefined) walk(v[lang], path ? `${path}.${lang}` : lang, inSeo)
        return
      }
    }
    if (Array.isArray(v)) {
      if (isPortableText(v)) {
        v.forEach((b, i) => {
          const p = `${path}[${i}]`
          if (isBlock(b)) {
            blocks.push({ ...b, _path: p })
            const defs = new Map((b.markDefs ?? []).map((d) => [d._key, d]))
            for (const c of b.children) {
              // A mention of a document ({ _type: "mention", _ref }) is an internal link to it.
              if (c?._type === 'mention' && typeof c._ref === 'string') { links.push({ href: '', ref: c._ref, text: '', nofollow: false, path: p, mention: true }); continue }
              for (const m of c?.marks ?? []) {
                const d = defs.get(m)
                if (!d) continue
                const ref = d.reference?._ref ?? d._ref ?? d.internal?._ref
                const href = typeof d.href === 'string' ? d.href : ''
                if (ref || href) links.push({ href, ref: ref ?? null, text: c.text ?? '', nofollow: !!(d.nofollow || /nofollow/.test(d.rel ?? '')), path: p })
              }
            }
          } else walk(b, p, inSeo)
        })
        return
      }
      v.forEach((x, i) => { if (x?._visibleFrom || x?._visibleUntil) timed = true; if (visibleAt(x, now)) walk(x, `${path}[${i}]`, inSeo) }) // TES-497: hidden sections
      return
    }
    if (!isObj(v)) return
    if (isImage(v)) {
      const alt = localized(v.alt, locale)
      images.push({ path, ref: v.asset._ref ?? v.asset._id, alt: typeof alt === 'string' ? alt.trim() : '', inSeo })
      return
    }
    for (const [k, x] of Object.entries(v)) if (!SKIP.has(k)) walk(x, path ? `${path}.${k}` : k, inSeo || (!path && k === seoPath))
  }
  walk(doc ?? {}, '', false)
  const paragraphs = !withText ? [] : blocks.map((b, order) => ({ b, order })).filter(({ b }) => !b.style || b.style === 'normal' || b.style === 'blockquote').map(({ b, order }) => ({ text: normalizeSpace(blockText(b)), path: b._path, list: !!b.listItem, order })).filter((p) => p.text)
  const headings = !withText ? [] : blocks.map((b, order) => ({ b, order })).filter(({ b }) => /^h[1-6]$/.test(b.style ?? '')).map(({ b, order }) => ({ level: Number(b.style.slice(1)), text: normalizeSpace(blockText(b)), path: b._path, order }))
  const title = titleOf(doc, locale, titleField)
  const summary = firstString(doc, SUMMARY_KEYS, locale)
  const text = !withText ? '' : blocks.map((b) => blockText(b)).join('\n')
  return {
    id: String(doc?._id ?? '').replace(/^drafts\./, ''), type: doc?._type ?? '', seo, seoPath, title, summary, slug: slugOf(doc, locale),
    metaTitle: str(own(seo.metaTitle ?? seo.title)), metaDescription: str(own(seo.metaDescription ?? seo.description)),
    keyphrase: keyphraseOf(doc, { seoField, locale, defaultLocale, fallbacks }), synonyms: (Array.isArray(own(seo.synonyms)) ? own(seo.synonyms) : []).map((s) => str(localized(s, locale))).filter(Boolean),
    canonical: str(own(seo.canonical ?? seo.canonicalUrl)), ogTitle: str(own(seo.ogTitle)), ogDescription: str(own(seo.ogDescription)), robots: robotsOf(seo),
    seoLocale: per ? locale : null,
    paragraphs, headings, links, images, text, hasBody: blocks.length > 0, timed,
  }
}

const str = (v) => (typeof v === 'string' ? normalizeSpace(v) : '')
const filled = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)
const time = (v) => { const t = typeof v === 'string' && v ? Date.parse(v) : NaN; return Number.isNaN(t) ? undefined : t }

/**
 * TES-497: is an array item shown at `now`, like `separe::visible()` (src/schema/pagebuilder.ts)? Not when `_hidden`, before
 * its `_visibleFrom` or from its `_visibleUntil`. Items without these keys are visible.
 */
export function visibleAt(item, now = Date.now()) {
  if (!isObj(item)) return true
  if (item._hidden === true) return false
  const at = typeof now === 'number' ? now : Date.parse(now)
  const from = time(item._visibleFrom)
  const until = time(item._visibleUntil)
  return !((from !== undefined && at < from) || (until !== undefined && at >= until))
}

/** The path of an SEO text: `seo.metaTitle`, or `seo.metaTitle.<locale>` when the texts are per language (0.44, TES-421). */
export const textPath = (x, name) => `${x.seoPath}.${name}${x.seoLocale ? `.${x.seoLocale}` : ''}`
