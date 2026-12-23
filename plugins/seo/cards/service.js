// The card of a document: its plan (template, values, theme, hash: cheap, no images loaded), its image (fonts and
// images loaded, rendered or read from the disk cache) and its public URL. Everything runs as the caller, so a card
// only ever holds what the caller may read; anonymous website requests see published content of public datasets.
import { SeoError } from '../server/error.js'
import { OG_THEME_KEYS, checkOgTheme } from '../../../sdk/og.js'
import { DEFAULT_THEME, allTemplates, assetIdOf, brandSlot, formatOf, hash, mappingOf, resolveTheme, sizeOf, typeConfig } from './config.js'
import { BUNDLED_FONTS, fontKind, fontsFor, imageDataUrl, renderCard, rendererStatus, uploadedFamily } from './render.js'
import { cached, clear, readCached, stats } from './cache.js'
import { SUGGESTED_FONTS, fontList, googleFiles } from './fonts.js'
import { REASONS, appliesOption } from '../studio/cards/applies.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const MAX_TEXT = 300
const IMAGE_CACHE = new Map()

/** A value read from a document as one line of text: localized values in `lang`, Portable Text as plain text. */
export function textOf(v, lang, fallbackLang) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    if (v.some((b) => isObj(b) && b._type === 'block')) return textOf(v.filter((b) => isObj(b) && b._type === 'block').map((b) => (b.children ?? []).map((c) => c?.text ?? '').join('')).join(' '), lang)
    return textOf(v.find((x) => textOf(x, lang)), lang, fallbackLang)
  }
  if (isObj(v)) {
    if (typeof v.current === 'string') return textOf(v.current) // a slug
    for (const k of [lang, fallbackLang]) if (k && v[k] !== undefined) return textOf(v[k], lang)
    const first = Object.entries(v).find(([k, x]) => !k.startsWith('_') && typeof x === 'string' && x.trim())
    return first ? textOf(first[1]) : ''
  }
  return ''
}

/** An image value (an image object, an asset id or a list of them) as an asset id. */
export function imageRefOf(v) {
  if (Array.isArray(v)) { for (const x of v) { const r = imageRefOf(x); if (r) return r } return '' }
  const id = assetIdOf(v)
  return id.startsWith('image-') ? id : ''
}

/**
 * An asset id a public card may draw: files in private storage (`private-image-…`) and private files of the media
 * library never are, whoever asks (an anonymous caller does not find the file, a signed-in one sees its visibility).
 */
const publicImage = (ctx, id) => {
  if (typeof id !== 'string' || !id || id.startsWith('private-')) return ''
  const asset = ctx.assets.get(id)
  return asset && asset.visibility !== 'private' ? id : ''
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

const dateOf = (v, lang) => {
  if (typeof v !== 'string' || !v) return ''
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return ''
  try { return new Intl.DateTimeFormat(lang || 'en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d) } catch { return v.slice(0, 10) }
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

/**
 * The plan of a document's card (sync): whether it has one, the template, the text values, the image ids, the theme
 * with sources, and the hash that names this version. Throws 404 when the document is missing.
 */
export function cardPlan(ctx, { id, perspective = 'published', site, lang, template: templateName, theme: override = {}, siteName: siteNameOverride }) {
  if (!id || typeof id !== 'string') throw new SeoError(400, 'bad_request', 'Pass the document id', 'e.g. ?id=hello-world')
  const base = id.replace(/^drafts\./, '')
  const rows = ctx.content.query('*[_id in $ids]{_id, _type, _lang, _sites, _updatedAt, _createdAt, publishedAt}', { ids: perspective === 'drafts' ? [base, `drafts.${base}`] : [base] }, perspective) ?? []
  const doc = rows.find((r) => r._id === `drafts.${base}`) ?? rows.find((r) => r._id === base || String(r._id).replace(/^drafts\./, '') === base)
  if (!doc) throw new SeoError(404, 'not_found', `Document ${base} not found${perspective === 'published' ? ' (published)' : ''}`, perspective === 'published' ? 'Cards are made from published documents; preview a draft with seo_card_preview' : 'Check the id (find it with query or search_documents)')
  const typeDef = ctx.schema?.type?.(doc._type)
  const types = ctx.schema?.types?.() ?? []
  const cfg = typeConfig({ typeDef, types, options: ctx.options ?? {}, settings: ctx.project.settings ?? {} })
  const templates = allTemplates(types)
  // Types without cards still preview (seo_card_preview tries templates on them) with the default template and conventions.
  const fallback = templates.find((t) => t.name === ctx.options?.template) ?? templates.find((t) => t.name === 'standard')
  let template = cfg.template ?? { ...fallback, source: 'default' }
  if (!cfg.mapping && typeDef) cfg.mapping = mappingOf(typeDef)
  if (templateName) {
    const t = templates.find((x) => x.name === templateName)
    if (!t) throw new SeoError(404, 'seo_unknown_template', `Unknown template "${templateName}"`, `Templates: ${templates.map((x) => x.name).join(', ')}`)
    template = { ...t, source: 'request' }
  }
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
  const so = typeof ctx.siteOptions === 'function' ? ctx.siteOptions(s.id) : ctx.options ?? {}
  // An unsaved site name from the Studio's settings page (or seo_card_preview) wins over the saved one.
  const siteName = (typeof siteNameOverride === 'string' && siteNameOverride.trim()) || (typeof so.cardSiteName === 'string' && so.cardSiteName.trim()) || s.name || ctx.brand?.name || ctx.project.name || ''
  const title = textOf(read.title, docLang, ctx.project.defaultLocale) || base
  const resolved = resolveTheme({ siteOptions: so, template, typeOverrides: cfg.themeOverrides ?? {}, override })
  // TES-532: a private file (`private-image-…`: a form upload, a file of a private document) is never drawn on a card,
  // which is public: the card is drawn as if the document (or the setting) had no image. /info and the card agree.
  const imageRef = publicImage(ctx, imageRefOf(read.image))
  const values = {
    title,
    subtitle: textOf(read.subtitle, docLang, ctx.project.defaultLocale),
    eyebrow: cfg.mapping?.eyebrow ? textOf(read.eyebrow, docLang, ctx.project.defaultLocale) : cfg.title ?? '',
    alt: textOf(read.alt, docLang, ctx.project.defaultLocale) || (siteName && siteName !== title ? `${title} – ${siteName}` : title),
    date: dateOf(doc.publishedAt ?? doc._createdAt, docLang),
    'site.name': siteName,
    'site.host': hostOf(s.url),
    'type.title': cfg.title ?? doc._type,
  }
  const size = sizeOf(template)
  const format = formatOf(template)
  const logo = publicImage(ctx, resolved.theme.logo), fallbackImage = publicImage(ctx, resolved.theme.fallbackImage)
  // TES-959: without a logo of its own the card has the project's Brand logo. Its file name changes with the image, so a
  // new logo is a new card. Brand images are public files; the organization's never comes here (ctx.brand).
  const slot = logo ? '' : brandSlot(ctx.brand, resolved.theme, template)
  const images = { image: imageRef || fallbackImage, logo: slot ? `brand:${slot}:${ctx.brand[slot].url.split('/').pop()}` : logo, fallbackImage }
  // Installed Google fonts are named by family in the theme; their files are part of the hash (a reinstall is a new card).
  const fonts = Object.fromEntries([resolved.theme.headingFont, resolved.theme.bodyFont].map((f) => [f, googleFiles(ctx, f)]).filter(([, files]) => files).map(([f, files]) => [f, files.map((x) => x.asset)]))
  const key = hash({ t: template.version, size, format, values, images, theme: resolved.theme, ...(Object.keys(fonts).length ? { fonts } : {}) })
  return {
    id: base, type: doc._type, perspective, lang: docLang, site: s.id, covered: cfg.covered, reason: cfg.reason, prefer: cfg.prefer ?? 'card',
    config: cfg, template, size, format, values, images, imageFrom: imageRef ? 'document' : images.image ? 'fallbackImage' : null,
    theme: resolved.theme, themeSources: slot ? { ...resolved.sources, logo: 'brand' } : resolved.sources, locked: resolved.locked, key, urlParams,
  }
}

const ext = (plan) => (plan.format === 'png' ? 'png' : 'jpg')

/**
 * The public URL of a plan's card (`?v=` is the hash: a changed card is a new URL for social networks). A plan for
 * another site or language than the document's own carries them (`&site=`, `&lang=`), so the URL serves that card.
 */
export const cardUrl = (ctx, plan) => `${ctx.publicUrl ?? ''}/plugins/seo/${encodeURIComponent(ctx.project.id)}/card/${encodeURIComponent(ctx.dataset?.name ?? 'production')}/${encodeURIComponent(plan.id)}.${ext(plan)}?v=${plan.key}${Object.entries(plan.urlParams ?? {}).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')}`

/** What a website's <head> needs: url, width, height, type and alt (the SEO plugin's meta answer embeds it). */
export function cardInfo(ctx, plan) {
  return {
    id: plan.id, type: plan.type, covered: plan.covered, reason: plan.reason, prefer: plan.prefer, template: plan.template.name,
    ...(plan.covered ? { url: cardUrl(ctx, plan), width: plan.size.width, height: plan.size.height, mimeType: plan.format === 'png' ? 'image/png' : 'image/jpeg', alt: plan.values.alt, v: plan.key } : {}),
  }
}

async function readAsset(ctx, id, { max }) {
  const k = `${ctx.project.id}\u0000${id}\u0000${max}`
  if (IMAGE_CACHE.has(k)) return IMAGE_CACHE.get(k)
  let url = ''
  try {
    const bytes = id.startsWith('brand:') ? await ctx.brand.read(id.split(':')[1]) : (await ctx.assets.read(id, { maxBytes: 40 * 1024 * 1024 })).bytes
    if (!bytes) throw new Error('the file is missing')
    url = await imageDataUrl(bytes, { max })
  } catch (e) {
    if (e?.status === 401 || e?.status === 403) throw e
    ctx.log.warn(`image ${id} could not be read for a share card: ${e.message}`)
    return '' // not remembered: a file that is missing for a moment must not blank the next cards too
  }
  IMAGE_CACHE.set(k, url)
  if (IMAGE_CACHE.size > 60) IMAGE_CACHE.delete(IMAGE_CACHE.keys().next().value)
  return url
}

async function fontFamily(ctx, value, uploads) {
  if (BUNDLED_FONTS[value]) return value
  const google = googleFiles(ctx, value)
  if (google) {
    try {
      const files = []
      for (const f of google) {
        const { bytes } = await ctx.assets.read(f.asset, { maxBytes: 12 * 1024 * 1024 })
        const kind = fontKind(bytes)
        if (!kind || kind === 'woff2') throw new Error(`${f.asset} is not a TTF, OTF or WOFF file`)
        files.push({ name: value, data: Buffer.from(bytes), weight: f.weight })
      }
      uploads.push(...files)
      return value
    } catch (e) { ctx.log.warn(`Google font ${value} could not be read: ${e.message}. Using Inter`) }
    return 'Inter'
  }
  if (typeof value === 'string' && /^file-/.test(value)) {
    try {
      const { bytes } = await ctx.assets.read(value, { maxBytes: 5 * 1024 * 1024 })
      const kind = fontKind(bytes)
      if (kind && kind !== 'woff2') { const name = uploadedFamily(value); uploads.push({ name, data: Buffer.from(bytes) }); return name }
      ctx.log.warn(`font ${value} is ${kind === 'woff2' ? 'WOFF2' : 'not a font'}; share cards need TTF, OTF or WOFF. Using Inter`)
    } catch (e) { ctx.log.warn(`font ${value} could not be read: ${e.message}. Using Inter`) }
  } else if (typeof value === 'string' && value) ctx.log.warn(`font ${value} is not installed; share cards use Inter. Install it with seo_card_font`)
  return 'Inter'
}

// Drawing a card is the expensive part (fonts and images are read, Satori lays out, sharp encodes): a few at a time,
// a short line behind them, and beyond that a request is told to come back instead of piling up in memory.
const MAX_RENDERS = 2
const MAX_WAITING = 40

/** Run at most `max` tasks at once, let `maxWaiting` more wait their turn, and refuse the rest with `busy()`. */
export function limiter(max, maxWaiting, busy) {
  let running = 0
  const waiting = []
  const run = async (fn) => {
    if (running >= max) {
      if (waiting.length >= maxWaiting) throw busy()
      await new Promise((resolve) => waiting.push(resolve)) // the finishing task hands its slot over
    } else running++
    try { return await fn() } finally {
      const next = waiting.shift()
      if (next) next(); else running--
    }
  }
  run.state = () => ({ running, waiting: waiting.length })
  return run
}
const renderSlot = limiter(MAX_RENDERS, MAX_WAITING, () => new SeoError(503, 'seo_card_busy', 'Too many share cards are being rendered right now', 'Try again in a few seconds; a card that was rendered once is served from the cache'))

/** Render a plan to image bytes (images and fonts loaded as the caller). At most MAX_RENDERS run at once. */
export const renderPlan = (ctx, plan) => renderSlot(() => drawPlan(ctx, plan))

async function drawPlan(ctx, plan) {
  const uploads = []
  const heading = await fontFamily(ctx, plan.theme.headingFont, uploads)
  const body = await fontFamily(ctx, plan.theme.bodyFont, uploads)
  const [image, logo, fallbackImage] = await Promise.all([
    plan.images.image ? readAsset(ctx, plan.images.image, { max: Math.max(plan.size.width, plan.size.height) }) : '',
    plan.images.logo ? readAsset(ctx, plan.images.logo, { max: 400 }) : '',
    plan.images.fallbackImage ? readAsset(ctx, plan.images.fallbackImage, { max: Math.max(plan.size.width, plan.size.height) }) : '',
  ])
  const values = { ...plan.values, image, logo }
  for (const k of OG_THEME_KEYS) values[`theme.${k}`] = plan.theme[k]
  Object.assign(values, { 'theme.headingFont': heading, 'theme.bodyFont': body, 'theme.logo': logo, 'theme.fallbackImage': fallbackImage })
  const out = await renderCard({ template: plan.template, values, fonts: fontsFor([heading, body], uploads), size: plan.size, format: plan.format })
  // TES-471: an image the card names that could not be read (a file not stored yet, a storage hiccup) makes the card
  // incomplete: it is served, but not cached on disk, so the card is drawn again once the image is readable.
  const incomplete = (!!plan.images.image && !image) || (!!plan.images.logo && !logo) || (!!plan.images.fallbackImage && !fallbackImage)
  return { ...out, incomplete }
}

/** How long an incomplete card is served from memory before it is drawn again (its image may be readable by then). */
export const INCOMPLETE_RETRY_MS = 60_000
const INCOMPLETE = new Map()
/** For tests: forget the incomplete cards held in memory (as if INCOMPLETE_RETRY_MS had passed). */
export const resetIncompleteCards = () => INCOMPLETE.clear()

/**
 * A published card's bytes, from the disk cache or rendered once into it. A card drawn without one of its images is
 * not written to the disk cache: it is kept in memory for INCOMPLETE_RETRY_MS (so a burst of requests does not redraw
 * it each time) and drawn again after that. `{ bytes, cached, incomplete }`.
 */
export async function publishedCard(ctx, plan, { now = Date.now() } = {}) {
  const k = `${ctx.cacheDir}\u0000${plan.key}`
  const held = INCOMPLETE.get(k)
  if (held && now - held.at < INCOMPLETE_RETRY_MS && !readCached(ctx.cacheDir, plan.key, ext(plan))) return { bytes: held.bytes, cached: true, incomplete: true }
  const r = await cached(ctx.cacheDir, plan.key, ext(plan), () => renderPlan(ctx, plan))
  if (r.incomplete) {
    INCOMPLETE.set(k, { bytes: r.bytes, at: now })
    if (INCOMPLETE.size > 50) INCOMPLETE.delete(INCOMPLETE.keys().next().value)
  } else INCOMPLETE.delete(k)
  return r
}

const PREVIEWS = new Map()
/** A preview (drafts, unsaved settings): rendered in memory, never written to disk; a small LRU absorbs repeats. */
export async function previewCard(ctx, plan) {
  const disk = plan.perspective === 'published' ? readCached(ctx.cacheDir, plan.key, ext(plan)) : null
  if (disk) return disk
  const k = `${ctx.project.id}\u0000${plan.key}`
  if (PREVIEWS.has(k)) return PREVIEWS.get(k)
  const { bytes, incomplete } = await renderPlan(ctx, plan)
  if (incomplete) return bytes // TES-471: drawn again next time, when the image may be readable
  PREVIEWS.set(k, bytes)
  if (PREVIEWS.size > 24) PREVIEWS.delete(PREVIEWS.keys().next().value)
  return bytes
}

/** Covered types and their configuration, every template, the renderer state, the cache and problems in the settings. */
export async function overview(ctx) {
  const types = ctx.schema?.types?.() ?? []
  const options = ctx.options ?? {}
  const docTypes = types.filter((t) => t.type === 'document' && !t.plugin)
  const templates = allTemplates(types).map(({ def, ...t }) => ({ ...t, size: def.size ?? { width: 1200, height: 630 }, format: def.format ?? 'jpeg', theme: def.theme ?? {} }))
  const rows = docTypes.map((t) => {
    const c = typeConfig({ typeDef: t, types, options, settings: ctx.project.settings ?? {} })
    const th = c.template ? resolveTheme({ siteOptions: options, template: c.template, typeOverrides: c.themeOverrides ?? {} }) : null
    return {
      type: t.name, title: t.title ?? t.name, covered: c.covered, reason: c.reason, source: c.source ?? null, hasUrl: !!c.hasUrl,
      template: c.template ? { name: c.template.name, source: c.template.source } : null,
      mapping: c.mapping ? Object.fromEntries(Object.entries(c.mapping).map(([k, m]) => [k, m ? { expr: m.expr, source: m.source } : null])) : null,
      prefer: c.prefer ?? null, locked: th?.locked ?? [], themeSources: th?.sources ?? null, theme: th?.theme ?? null,
    }
  })
  const issues = []
  const names = new Set(templates.map((t) => t.name))
  if (typeof options.template === 'string' && options.template && !names.has(options.template)) issues.push({ path: 'template', message: `Unknown template "${options.template}"`, hint: `Templates: ${[...names].join(', ')}` })
  for (const [i, r] of (Array.isArray(options.typeTemplates) ? options.typeTemplates : []).entries()) {
    if (!isObj(r)) continue
    if (r.template && !names.has(r.template)) issues.push({ path: `typeTemplates[${i}].template`, message: `Unknown template "${r.template}"` })
    if (r.type && !docTypes.some((t) => t.name === r.type)) issues.push({ path: `typeTemplates[${i}].type`, message: `Unknown document type "${r.type}"` })
    const owned = docTypes.find((t) => t.name === r.type && isObj(t.options?.og) && t.options.og.template)
    if (owned) issues.push({ path: `typeTemplates[${i}]`, message: `The schema sets the template of ${r.type} (options.og.template); this setting has no effect` })
  }
  // The applies-to list: unknown types, private types and types the schema decides have no effect there.
  const list = appliesOption(options)
  for (const k of ['on', 'off']) {
    for (const t of list[k]) {
      const row = rows.find((r) => r.type === t)
      if (!row) issues.push({ path: `cardTypes.${k}`, message: `Unknown document type "${t}"`, hint: `Remove it: seo_card_types { "types": { "${t}": null } }` })
      else if (row.source === 'private') issues.push({ path: `cardTypes.${k}`, message: `${row.title} (${t}) is private: private types never get share images`, hint: 'Remove it from the list' })
      else if (row.source === 'code') issues.push({ path: `cardTypes.${k}`, message: `The schema decides for ${row.title} (${t}) (options.og), so this entry has no effect`, hint: 'Remove it, or change options.og in code' })
    }
  }
  const themeIssues = checkOgTheme(Object.fromEntries(['background', 'text', 'muted', 'accent', 'fallbackBackground', 'headingFont', 'bodyFont'].filter((k) => typeof options[k] === 'string' && options[k]).map((k) => [k, options[k]])))
  issues.push(...themeIssues)
  const installed = fontList(ctx)
  const siteRows = Array.isArray(options.sites) ? options.sites.map((s, i) => [s, `sites[${i}].`]) : []
  for (const [o, prefix] of [[options, ''], ...siteRows]) {
    for (const k of ['headingFont', 'bodyFont']) {
      const v = isObj(o) ? o[k] : null
      if (typeof v !== 'string' || !v || BUNDLED_FONTS[v] || /^file-/.test(v)) continue
      const g = installed.find((f) => f.family === v)
      if (!g) issues.push({ path: `${prefix}${k}`, message: `The font "${v}" is not installed, so cards use Inter`, hint: `Install it from Google Fonts: seo_card_font { "family": "${v}" }, or the Share images page` })
      else if (!g.inDataset) issues.push({ path: `${prefix}${k}`, message: `The font "${v}" is installed in ${g.datasets.join(', ')}, not in this dataset, so its cards use Inter`, hint: `Install it here too: seo_card_font { "family": "${v}" } with this dataset` })
    }
  }
  return {
    renderer: await rendererStatus(),
    defaults: DEFAULT_THEME,
    fonts: Object.keys(BUNDLED_FONTS),
    googleFonts: { installed, suggested: SUGGESTED_FONTS, browse: 'https://fonts.google.com' },
    templates, types: rows, reasons: REASONS, issues,
    cache: stats(ctx.cacheDir),
  }
}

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
    const { bytes } = await publishedCard(ctx, p)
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
      await publishedCard(ctx, p)
      n++
    } catch (e) {
      if (e?.code === 'seo_renderer_missing') return n
      if (e?.status !== 404) ctx.log.warn(`share card of ${d._id} not rendered: ${e.message}`)
    }
  }
  return n
}

