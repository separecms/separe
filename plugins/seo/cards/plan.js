// What is on the card of a document: its template, text values, image ids, theme and hash (cheap: two queries, no image is
// loaded), and its public URL. Everything runs as the caller, so a card only ever holds what the caller may read;
// anonymous website requests see published content of public datasets.
import { SeoError } from '../server/error.js'
import { OG_THEME_KEYS, checkOgLayout, checkOgTheme, ogTemplateRoot, ogValuesIn } from '../../../sdk/og.js'
import { allTemplates, assetIdOf, brandSlot, formatOf, hash, mappingOf, pageConfig, resolveTheme, sizeOf, templateVersion, typeConfig } from './config.js'
import { cardFields, ownValues } from './fields.js'
import { googleFiles } from './fonts.js'
import { frameOf } from './pictures.js'
import { renewalsOf } from './renew.js'
import { dateOf, textOf } from './text.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** The first image of a value (an image object, an asset id or a list of them): `{ id, value }`, or null. */
export function imageIn(v) {
  if (Array.isArray(v)) { for (const x of v) { const hit = imageIn(x); if (hit) return hit } return null }
  const id = assetIdOf(v)
  return id.startsWith('image-') ? { id, value: v } : null
}

/**
 * The file of an asset id a public card may draw, or null: files in private storage (`private-image-…`) and private files of the media
 * library never are, whoever asks (an anonymous caller does not find the file, a signed-in one sees its visibility).
 */
const publicImage = (ctx, id) => {
  if (typeof id !== 'string' || !id || id.startsWith('private-')) return null
  const asset = ctx.assets.get(id)
  return asset && asset.visibility !== 'private' ? asset : null
}

const hostOf = (u) => { try { return new URL(u).host } catch { return '' } }

/** The languages a project knows: its locales, the routing languages (project and sites) and the default. */
function knownLanguages(ctx) {
  const s = ctx.project.settings ?? {}
  const ids = (list) => (Array.isArray(list) ? list.map((l) => (isObj(l) ? l.id : l)).filter((x) => typeof x === 'string' && x) : [])
  const sites = Array.isArray(s.sites) ? s.sites.filter(isObj) : []
  return new Set([...ids(ctx.project.locales), ...ids(s.i18n?.languages), ...sites.flatMap((x) => ids(x.i18n?.languages)), ctx.project.defaultLocale].filter(Boolean))
}

function siteOf(ctx, doc, site) {
  const sites = Array.isArray(ctx.project.settings?.sites) ? ctx.project.settings.sites.filter(isObj) : []
  const id = site || (Array.isArray(doc?._sites) && doc._sites[0]) || sites[0]?.id || null
  const s = sites.find((x) => x.id === id) ?? sites[0] ?? null
  let url = typeof s?.url === 'string' ? s.url : ''
  if (!url) { try { url = ctx.routes?.site?.(id ?? undefined)?.url ?? '' } catch { url = '' } }
  return { id: s?.id ?? id ?? null, name: typeof s?.name === 'string' ? s.name : '', url }
}

/** The values of the Studio's theme override (an unsaved preview): only theme keys, checked like the schema's. */
export function themeOverride(raw) {
  if (raw === undefined || raw === null || raw === '') return {}
  let v = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { throw new SeoError(400, 'bad_request', 'theme must be a JSON object of theme tokens', `Tokens: ${OG_THEME_KEYS.join(', ')}`) } }
  if (!isObj(v)) throw new SeoError(400, 'bad_request', 'theme must be an object of theme tokens', `Tokens: ${OG_THEME_KEYS.join(', ')}`)
  const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined && x !== ''))
  const issues = checkOgTheme(clean)
  if (issues.length) throw new SeoError(400, 'bad_request', `Invalid theme: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`, 'Colours are CSS colours, fonts a bundled family or a font file id, images an image id', issues)
  return clean
}

/** The template a caller asks to try: a stored or built-in one by name, or an unsaved `layout` (the builder). */
function requested(templates, name, layout) {
  if (layout) {
    const issues = checkOgLayout(layout)
    if (issues.length) throw new SeoError(422, 'seo_invalid_template', `The layout is not valid: ${issues.slice(0, 5).map((i) => `${i.path || 'layout'}: ${i.message}`).join('; ')}`, 'The blocks and keys of a layout: docs/reference/share-images.md', issues)
    const root = ogTemplateRoot({ layout })
    return { name: name || 'preview', title: name || 'Preview', source: 'request', def: { layout, root }, version: templateVersion({ root }) }
  }
  if (!name) return null
  const t = templates.find((x) => x.name === name)
  if (!t) throw new SeoError(404, 'seo_unknown_template', `Unknown template "${name}"`, `Templates: ${templates.map((x) => x.name).join(', ')}`)
  return { ...t, source: 'request' }
}

/** An unsaved layout from a request (JSON text or an object), or null. Its size is limited before it is read. */
export function layoutOf(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  let v = raw
  if (typeof raw === 'string') {
    if (raw.length > 8000) throw new SeoError(400, 'bad_request', 'The layout is too long', 'A layout has at most 12 blocks')
    try { v = JSON.parse(raw) } catch { throw new SeoError(400, 'bad_request', 'layout must be a JSON object', 'e.g. { "middle": [{ "block": "title" }] }') }
  }
  if (!isObj(v)) throw new SeoError(400, 'bad_request', 'layout must be an object of image, ground, top, middle and bottom', 'e.g. { "middle": [{ "block": "title" }] }')
  return v
}

/**
 * The plan of a document's card (sync): whether it has one, the template, the text values, the image ids, the theme
 * with sources, and the hash that names this version. Throws 404 when the document is missing. `noPicture`: a try without its picture.
 */
export function cardPlan(ctx, { id, perspective = 'published', site, lang, template: templateName, layout, theme: override = {}, siteName: siteNameOverride, noPicture = false }) {
  if (!id || typeof id !== 'string') throw new SeoError(400, 'bad_request', 'Pass the document id', 'e.g. ?id=hello-world')
  const base = id.replace(/^drafts\./, '')
  const rows = ctx.content.query('*[_id in $ids]{_id, _type, _lang, _sites, _updatedAt, _createdAt, publishedAt}', { ids: perspective === 'drafts' ? [base, `drafts.${base}`] : [base] }, perspective) ?? []
  const doc = rows.find((r) => r._id === `drafts.${base}`) ?? rows.find((r) => r._id === base || String(r._id).replace(/^drafts\./, '') === base)
  if (!doc) throw new SeoError(404, 'not_found', `Document ${base} not found${perspective === 'published' ? ' (published)' : ''}`, perspective === 'published' ? 'Cards are made from published documents; preview a draft with seo_card_preview' : 'Check the id (find it with query or search_documents)')
  const typeDef = ctx.schema?.type?.(doc._type)
  const types = ctx.schema?.types?.() ?? []
  const cfg = typeConfig({ typeDef, types, options: ctx.options ?? {}, settings: ctx.project.settings ?? {} })
  const templates = allTemplates(types, ctx.options ?? {})
  // Types without cards still preview (seo_card_preview tries templates on them) with the default template and conventions.
  const fallback = templates.find((t) => t.name === ctx.options?.template) ?? templates.find((t) => t.name === 'standard')
  const asked = requested(templates, templateName, layout)
  const template = asked ?? cfg.template ?? { ...fallback, source: 'default' }
  if (!cfg.mapping && typeDef) cfg.mapping = mappingOf(typeDef)
  // A requested language counts only when the project has it. Any other `?lang=` is ignored: on the public card route
  // every spelling would otherwise be a new card version (a render and a file) for anyone who asks.
  const defaultLang = doc._lang || ctx.project.defaultLocale || 'en'
  const docLang = (typeof lang === 'string' && lang && (lang === doc._lang || knownLanguages(ctx).has(lang)) ? lang : '') || defaultLang
  const proj = Object.entries(cfg.mapping ?? {}).filter(([, m]) => m).map(([k, m]) => `"${k}": (${m.expr})`).join(', ')
  // `$lang` is the card's language: mappings such as a taxonomy's preview title read `separe::locale(title, $lang)`.
  const read = proj ? ctx.content.query(`*[_id == $id][0]{${proj}}`, { id: doc._id, lang: docLang }, perspective) ?? {} : {}
  const s = siteOf(ctx, doc, site)
  // What the card URL must carry so that the card route plans the same card: the site and language of this plan when
  // they are not the ones a bare URL gets (the document's first site, its own language).
  const bare = site ? siteOf(ctx, doc, undefined) : s
  const urlParams = { ...(s.id && s.id !== bare.id ? { site: s.id } : {}), ...(docLang !== defaultLang ? { lang: docLang } : {}) }
  const text = (v) => textOf(v, docLang, ctx.project.defaultLocale)
  const used = ogValuesIn(template.def.root)
  const own = ownValues(ctx, { id: doc._id, type: doc._type, used, lang: docLang, fallback: ctx.project.defaultLocale, perspective })
  const known = new Set(cardFields(ctx, doc._type).map((f) => f.name))
  return {
    ...drawnWith(ctx, {
      template, override, siteNameOverride, site: s, kind: cfg.title ?? '', typeOverrides: cfg.themeOverrides, image: noPicture ? null : imageIn(read.image),
      ownTitle: text(read.title), alt: text(read.alt), marks: renewalsOf(ctx, { id: base, type: doc._type, site: s.id }),
      values: { subtitle: text(read.subtitle), eyebrow: cfg.mapping?.eyebrow ? text(read.eyebrow) : cfg.title ?? '', date: dateOf(doc.publishedAt ?? doc._createdAt, docLang), 'type.title': cfg.title ?? doc._type, ...own },
    }),
    id: base, type: doc._type, perspective, lang: docLang, covered: cfg.covered, reason: cfg.reason, prefer: cfg.prefer ?? 'card',
    config: cfg, problem: asked ? null : cfg.problem ?? null, urlParams,
    missingFields: [...used].filter((n) => n.startsWith('field.') && !known.has(n.slice(6))).map((n) => n.slice(6)),
  }
}

/**
 * The plan of a page that is no document (an archive, a page of the app, a start page without a document): `page` is
 * its key (`archive:post`), the texts are the ones its metadata has, so nothing of a request is ever drawn.
 */
export function pageCardPlan(ctx, { page, title, subtitle = '', lang, site, template: templateName, layout, theme: override = {}, siteName: siteNameOverride }) {
  const types = ctx.schema?.types?.() ?? []
  const cfg = pageConfig({ page, types, options: ctx.options ?? {} })
  const asked = requested(allTemplates(types, ctx.options ?? {}), templateName, layout)
  const template = asked ?? cfg.template
  const s = siteOf(ctx, null, site)
  const used = ogValuesIn(template.def.root)
  const type = page.startsWith('archive:') ? types.find((t) => t.name === page.slice(8)) : null
  const kind = type?.title ?? ''
  return {
    ...drawnWith(ctx, {
      template, override, siteNameOverride, site: s, kind, image: null, ownTitle: textOf(title, lang), alt: '', marks: renewalsOf(ctx, { page, site: s.id }),
      values: { subtitle: textOf(subtitle, lang), eyebrow: '', date: '', 'type.title': kind, ...Object.fromEntries([...used].filter((n) => n === 'author' || n.startsWith('field.')).map((n) => [n, ''])) },
    }),
    id: null, page, type: null, perspective: 'published', lang, covered: cfg.covered, reason: cfg.reason, prefer: 'card', config: { ...cfg, title: kind || page }, problem: asked ? null : cfg.problem,
    urlParams: { ...(page === 'start' ? {} : { name: page.slice(page.indexOf(':') + 1) }), ...(s.id ? { site: s.id } : {}), ...(lang ? { lang } : {}) }, missingFields: [],
  }
}

/** What the plans of documents and pages share: the names on the card, the theme, the pictures and the hash. */
function drawnWith(ctx, { template, override, siteNameOverride, site: s, kind, typeOverrides = {}, image: own, ownTitle, alt, values: texts, marks }) {
  const so = typeof ctx.siteOptions === 'function' ? ctx.siteOptions(s.id) : ctx.options ?? {}
  // An unsaved site name from the Studio's settings page (or seo_card_preview) wins over the saved one.
  const siteName = (typeof siteNameOverride === 'string' && siteNameOverride.trim()) || (typeof so.cardSiteName === 'string' && so.cardSiteName.trim()) || s.name || ctx.brand?.name || ctx.project.name || ''
  // A page without a title: the site's name, else what kind of page it is. Never its id.
  const title = ownTitle || siteName || kind || texts['type.title']
  const resolved = resolveTheme({ siteOptions: so, template, typeOverrides, override })
  // TES-532: a private file (`private-image-…`: a form upload, a file of a private document) is never drawn on a card,
  // which is public: the card is drawn as if the document (or the setting) had no image. /info and the card agree.
  const ownFile = publicImage(ctx, own?.id)
  const values = {
    title, subtitle: texts.subtitle, eyebrow: texts.eyebrow, alt: alt || (siteName && siteName !== title ? `${title} – ${siteName}` : title), date: texts.date,
    'site.name': siteName, 'site.host': hostOf(s.url), 'type.title': texts['type.title'],
    ...Object.fromEntries(Object.entries(texts).filter(([k]) => k === 'author' || k.startsWith('field.'))),
  }
  const size = sizeOf(template)
  const format = formatOf(template)
  const logo = publicImage(ctx, resolved.theme.logo) ? resolved.theme.logo : ''
  const fallbackFile = publicImage(ctx, resolved.theme.fallbackImage), fallbackImage = fallbackFile ? resolved.theme.fallbackImage : ''
  // TES-959: without a logo of its own the card has the project's Brand logo. Its file name changes with the image, so a
  // new logo is a new card. Brand images are public files; the organization's never comes here (ctx.brand).
  const slot = logo ? '' : brandSlot(ctx.brand, resolved.theme, template, !!(ownFile || fallbackFile))
  const images = { image: ownFile ? own.id : fallbackImage, logo: slot ? `brand:${slot}:${ctx.brand[slot].url.split('/').pop()}` : logo, fallbackImage }
  // The crop and the hotspot of the pictures: part of the hash, so a new crop is a new card.
  const fallbackFrame = fallbackFile ? frameOf(null, fallbackFile) : null
  const frames = { image: ownFile ? frameOf(own.value, ownFile) : fallbackFrame, fallbackImage: fallbackFrame }
  // Installed Google fonts are named by family in the theme; their files are part of the hash (a reinstall is a new card).
  const fonts = Object.fromEntries([resolved.theme.headingFont, resolved.theme.bodyFont].map((f) => [f, googleFiles(ctx, f)]).filter(([, files]) => files).map(([f, files]) => [f, files.map((x) => x.asset)]))
  const key = hash({ t: template.version, size, format, values, images, frames, theme: resolved.theme, ...(Object.keys(fonts).length ? { fonts } : {}), ...(marks.length ? { marks } : {}) })
  return {
    site: s.id, template, size, format, values, hasTitle: !!ownTitle, images, frames, imageFrom: ownFile ? 'document' : images.image ? 'fallbackImage' : null,
    theme: resolved.theme, themeSources: slot ? { ...resolved.sources, logo: 'brand' } : resolved.sources, locked: resolved.locked, key,
  }
}

/** The file extension of a plan's card. */
export const ext = (plan) => (plan.format === 'png' ? 'png' : 'jpg')

/**
 * The public URL of a plan's card (`?v=` is the hash: a changed card is a new URL for social networks). A plan for
 * another site or language than the document's own carries them (`&site=`, `&lang=`), so the URL serves that card.
 */
export const cardUrl = (ctx, plan) => {
  const [route, file] = plan.page ? ['card-page', plan.page.split(':')[0]] : ['card', plan.id]
  return `${ctx.publicUrl ?? ''}/plugins/seo/${encodeURIComponent(ctx.project.id)}/${route}/${encodeURIComponent(ctx.dataset?.name ?? 'production')}/${encodeURIComponent(file)}.${ext(plan)}?v=${plan.key}${Object.entries(plan.urlParams ?? {}).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')}`
}

/**
 * What a website's <head> needs: url, width, height, type and alt (the SEO plugin's meta answer embeds it). A private
 * dataset names no card (`private_dataset`): a network has no token, so the address would answer 401.
 */
export function cardInfo(ctx, plan) {
  const named = plan.covered && ctx.dataset?.visibility !== 'private'
  return {
    id: plan.id, type: plan.type, ...(plan.page ? { page: plan.page } : {}), covered: named, reason: plan.covered && !named ? 'private_dataset' : plan.reason, prefer: plan.prefer, template: plan.template.name,
    ...(plan.problem ? { problem: plan.problem } : {}),
    ...(named ? { url: cardUrl(ctx, plan), width: plan.size.width, height: plan.size.height, mimeType: plan.format === 'png' ? 'image/png' : 'image/jpeg', alt: plan.values.alt, v: plan.key } : {}),
  }
}
