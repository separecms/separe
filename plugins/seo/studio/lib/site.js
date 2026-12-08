// Site defaults (TES-354): the `seoSite` object a project adds to its own site settings singleton, normalized for one
// language, plus the title templates and the checks the Site defaults view and `seo_settings_check` show. Pure and
// browser-safe: the server, the Studio and the tests share it.
//
//   siteDefaults(settingsDoc, { field, langs }) → { found, siteName, tagline, titleTemplate, separator, description, image,
//     logo, xHandle, robots, types: { [type]: { titleTemplate, archiveTitle, … } }, … }
//   applyTemplate('{title} {sep} {siteName}', { title, siteName, sep, tagline }) → "Post – Acme" (no dangling separators)
//   pageOf(site, { route, path }) → the `seoSite.pages[]` entry of an app route (TES-359), or null
import { isImage } from './extract.js'
import { localized, normalizeSpace } from './text.js'

/** Separators editors pick from (Yoast's short list). The default is the en dash. */
export const SEPARATORS = ['–', '|', '·', '-', ':']
export const DEFAULT_SEPARATOR = '–'
/** Separators that attach to the word before them, with no space: "About: Acme". */
export const ATTACHED = [':', ',']
/** The built-in site title template: the page title, then the site name. With no site name it is the page title alone. */
export const DEFAULT_TEMPLATE = '{title} {sep} {siteName}'
/** The homepage title when the front page has no meta title: `{siteName} – {tagline}` (Google: no "Home"). */
export const HOME_TEMPLATE = '{siteName} {sep} {tagline}'
export const TEMPLATE_VARS = ['title', 'siteName', 'sep', 'tagline']
export const OG_TYPES = ['website', 'article']
export const IMAGE_PREVIEWS = ['none', 'standard', 'large']
/** Google: a logo of at least 112 × 112 px; share images of 1200 × 630 px (Open Graph, X). */
export const LOGO_MIN = 112
export const SHARE_IMAGE = { width: 1200, height: 630 }

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? normalizeSpace(v) : '')
const GLUE = '\\s–—|·:•/\\\\-'

/** A field-level localized value in the first language of `langs` that has one (plain values pass through). */
export function textIn(value, langs = []) {
  for (const l of langs.length ? langs : [undefined]) {
    const v = l === undefined ? value : localized(value, l)
    if (typeof v === 'string' && v.trim()) return normalizeSpace(v)
  }
  return ''
}

/** Width and height from an image asset id (`image-<hash>-<w>x<h>-<ext>`), or null. */
export function imageDims(image) {
  const ref = isObj(image) && isObj(image.asset) ? image.asset._ref ?? image.asset._id : typeof image === 'string' ? image : null
  const m = /^image-[A-Za-z0-9]+-(\d+)x(\d+)-[a-z0-9]+$/.exec(ref ?? '')
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}

/** `@handle` (accepts "handle", "@handle" and x.com / twitter.com profile URLs), or '' when it is not one. */
export function xHandleOf(v) {
  const s = str(v).replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').replace(/\/.*$/, '')
  const h = s.startsWith('@') ? s : s ? `@${s}` : ''
  return /^@\w{1,15}$/.test(h) ? h : ''
}

/** Template variables used in a template that are not known (`{page}` before it exists): a check error. */
export function unknownVariables(template) {
  return [...String(template ?? '').matchAll(/\{([^{}\s]*)\}/g)].map((m) => m[1]).filter((v) => !TEMPLATE_VARS.includes(v))
}
export const hasTitleVar = (template) => /\{title\}|%s/.test(String(template ?? ''))

/**
 * Fill a title template. `%s` is an alias of `{title}`; unknown variables render as nothing. Separators and spaces that
 * the template puts next to an empty variable are dropped, so an empty site name or tagline leaves no "Post · ".
 * Values are never trimmed of their own punctuation. A colon (or comma) separator attaches to the word before it.
 */
export function applyTemplate(template, vars = {}) {
  const t = String(template || DEFAULT_TEMPLATE).replace(/%s/g, '{title}')
  const parts = []
  let last = 0
  for (const m of t.matchAll(/\{([^{}\s]*)\}/g)) {
    parts.push({ text: t.slice(last, m.index), lit: true })
    if (m[1] === 'sep') parts.push({ text: vars.sep || DEFAULT_SEPARATOR, lit: true })
    else parts.push({ text: TEMPLATE_VARS.includes(m[1]) ? str(vars[m[1]]) : '', lit: false })
    last = m.index + m[0].length
  }
  parts.push({ text: t.slice(last), lit: true })
  const merged = []
  for (const p of parts) {
    if (!p.lit && !p.text) continue
    const prev = merged.at(-1)
    if (prev && prev.lit && p.lit) prev.text += p.text
    else merged.push({ ...p })
  }
  const edgeStart = new RegExp(`^[${GLUE}]+`)
  const edgeEnd = new RegExp(`[${GLUE}]+$`)
  const onlyGlue = new RegExp(`^[${GLUE}]*$`)
  if (merged[0]?.lit) merged[0].text = merged[0].text.replace(edgeStart, '')
  if (merged.at(-1)?.lit) merged.at(-1).text = merged.at(-1).text.replace(edgeEnd, '')
  for (const p of merged) {
    // Between two values, a run of separators left by an empty variable collapses to the first one: "A –  – B" → "A – B".
    if (p.lit && onlyGlue.test(p.text)) p.text = p.text.replace(new RegExp(`([–—|·:•/\\\\-])(?:\\s*[–—|·:•/\\\\-])+`, 'g'), '$1')
  }
  // A colon or comma attaches to the word before it: "About: Acme", never "About : Acme" (values keep their own spacing).
  const sep = vars.sep || DEFAULT_SEPARATOR
  if (ATTACHED.includes(sep)) for (const p of merged) if (p.lit) p.text = p.text.replace(new RegExp(`\\s+${sep}`, 'g'), sep)
  return normalizeSpace(merged.map((p) => p.text).join(''))
}

/** Site settings with no `seoSite` value: the built-in defaults (titles are the page titles). */
export const EMPTY_SITE = Object.freeze({
  found: false, document: null, field: null, siteName: '', siteNameFrom: null, alternateName: '', tagline: '', kind: 'organization',
  taglineFrom: null, legalName: '', founder: null, logo: null, sameAs: [], email: '', telephone: '', titleTemplate: DEFAULT_TEMPLATE, titleTemplateFrom: 'builtin',
  separator: DEFAULT_SEPARATOR, description: '', image: null, xHandle: '', robots: { maxImagePreview: 'large' }, types: {}, pages: [],
})

/**
 * An app route as `seoSite.pages[]` stores and matches it (TES-359): a path or a `pathnames` key with a leading slash,
 * without query, fragment or trailing slash. An absolute URL keeps its path. '' when there is nothing to match.
 */
export function normalizeRoute(value) {
  let s = str(value)
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) { try { s = new URL(s).pathname } catch { return '' } }
  s = s.replace(/[?#].*$/, '').replace(/\/{2,}/g, '/')
  if (!s.startsWith('/')) s = `/${s}`
  return s.length > 1 ? s.replace(/\/+$/, '') : s
}

/** Why a `pages[].route` cannot match anything, or '' (the validator and the check share it). */
export function pageRouteProblem(value) {
  const s = str(value)
  if (!s) return 'The route is empty'
  if (/\s/.test(s)) return 'A route has no spaces; use the path, e.g. /contact'
  if (!s.startsWith('/') && !/^https?:\/\//i.test(s)) return `Start the route with "/", e.g. /${s.replace(/^\/*/, '')}`
  return ''
}

/**
 * The `seoSite.pages[]` entry of an app route: by its `pathnames` key (`route`), else by the page's path (the
 * language-relative path first, then the public path). The first entry for a route wins.
 */
export function pageOf(site, { route, path, paths = [] } = {}) {
  const list = site?.pages ?? []
  if (!list.length) return null
  const wanted = [route, path, ...paths].map(normalizeRoute).filter(Boolean)
  for (const w of wanted) { const hit = list.find((p) => p.route === w); if (hit) return hit }
  return null
}

/**
 * The site defaults of one language from the site settings document. `field` is the document's `seoSite` field;
 * `langs` the language and its fallbacks (field-level localized values). The site name falls back to the settings
 * document's own `siteName`, `title` or `name` field and the tagline to its own `tagline`, so a project that already
 * has them does not type them twice.
 */
export function siteDefaults(doc, { field = 'seo', langs = [] } = {}) {
  const raw = isObj(doc) && isObj(doc[field]) ? doc[field] : null
  const s = raw ?? {}
  const t = (v) => textIn(v, langs)
  const own = t(s.siteName)
  const sibling = own ? '' : t(doc?.siteName) || t(doc?.title) || t(doc?.name)
  const tagline = t(s.tagline)
  const siblingTagline = tagline ? '' : t(doc?.tagline)
  const template = str(s.titleTemplate)
  const robots = isObj(s.robots) ? s.robots : {}
  const types = {}
  ;(Array.isArray(s.types) ? s.types : []).forEach((x, index) => {
    if (!isObj(x) || typeof x.type !== 'string' || !x.type || types[x.type]) return
    types[x.type] = {
      index, key: x._key ?? null, titleTemplate: str(x.titleTemplate), archiveTitle: t(x.archiveTitle), archiveDescription: t(x.archiveDescription),
      image: isImage(x.image) ? x.image : null, noIndex: x.noIndex === true, noIndexArchive: x.noIndexArchive === true,
      ogType: OG_TYPES.includes(x.ogType) ? x.ogType : '',
    }
  })
  const pages = []
  ;(Array.isArray(s.pages) ? s.pages : []).forEach((x, index) => {
    if (!isObj(x)) return
    const route = normalizeRoute(x.route)
    if (!route || pageRouteProblem(x.route) || pages.some((p) => p.route === route)) return
    pages.push({ index, key: x._key ?? null, route, title: t(x.title), description: t(x.description), image: isImage(x.image) ? x.image : null, noIndex: x.noIndex === true })
  })
  return {
    found: !!raw, document: isObj(doc) ? String(doc._id ?? '').replace(/^drafts\./, '') || null : null, field: raw ? field : null,
    siteName: own || sibling, siteNameFrom: own ? 'site' : sibling ? 'settings' : null,
    alternateName: t(s.alternateName), tagline: tagline || siblingTagline, taglineFrom: tagline ? 'site' : siblingTagline ? 'settings' : null, kind: s.kind === 'person' ? 'person' : 'organization', legalName: t(s.legalName),
    logo: isImage(s.logo) ? s.logo : null,
    sameAs: (Array.isArray(s.sameAs) ? s.sameAs : []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)),
    email: str(s.email), telephone: str(s.telephone), founder: founderOf(s.founder),
    titleTemplate: template || DEFAULT_TEMPLATE, titleTemplateFrom: template ? 'site' : 'builtin',
    separator: SEPARATORS.includes(s.separator) ? s.separator : DEFAULT_SEPARATOR,
    description: t(s.description), image: isImage(s.image) ? s.image : null, xHandle: xHandleOf(s.xHandle),
    robots: {
      maxImagePreview: IMAGE_PREVIEWS.includes(robots.maxImagePreview) ? robots.maxImagePreview : 'large',
      ...(typeof robots.maxSnippet === 'number' ? { maxSnippet: robots.maxSnippet } : {}),
    },
    types, pages,
  }
}

/** The organization's founder (`seoSite.founder`): a name, and an http(s) URL when there is one; null without a name. */
function founderOf(v) {
  const name = isObj(v) && typeof v.name === 'string' ? v.name.trim() : ''
  if (!name) return null
  const url = typeof v.url === 'string' && /^https?:\/\//i.test(v.url.trim()) ? v.url.trim() : ''
  return url ? { name, url } : { name }
}

/** Image refs the site defaults need resolved (logo, share image, per-type and app route images). */
export function siteImageRefs(site) {
  const refs = [site?.logo, site?.image, ...Object.values(site?.types ?? {}).map((t) => t.image), ...(site?.pages ?? []).map((p) => p.image)]
  return refs.filter(isImage).map((i) => i.asset._ref ?? i.asset._id)
}

/**
 * Problems in the site defaults that the form cannot catch, as `{ code, severity, path, message, fix }`. `path` is
 * relative to the settings document (`seo.titleTemplate`). Missing-settings codes come from the server (it knows the
 * schema); these cover the values.
 */
export function checkSite(site, { raw = null, descriptionMin = 50, descriptionMax = 160 } = {}) {
  const issues = []
  const f = site.field ?? 'seo'
  const add = (code, severity, path, message, fix) => issues.push({ code, severity, path: path ? `${f}.${path}` : f, message, ...(fix ? { fix } : {}) })
  if (!site.siteName) add('missing_site_name', 'warning', 'siteName', 'There is no site name: titles have no brand, and there is no WebSite or Organization markup.', 'Set the site name (Google shows it next to every result).')
  else if (site.siteNameFrom === 'settings') add('site_name_from_settings', 'info', 'siteName', `The site name "${site.siteName}" comes from the settings document's own name field.`)
  if (!site.tagline) add('missing_tagline', 'info', 'tagline', 'There is no tagline: the homepage title is the site name alone.', 'Add a short tagline, or give the front page its own meta title.')
  const dl = [...site.description].length
  if (!site.description) add('missing_description', 'warning', 'description', 'There is no site description for the homepage and social cards.', `Write ${descriptionMin}–${descriptionMax} characters about what the site offers.`)
  else if (dl > descriptionMax) add('description_too_long', 'warning', 'description', `The site description has ${dl} characters; search results cut it after about ${descriptionMax}.`, 'Shorten it.')
  else if (dl < descriptionMin) add('description_too_short', 'info', 'description', `The site description is short (${dl} characters).`, `Aim for ${descriptionMin}–${descriptionMax} characters.`)
  const tpl = raw?.titleTemplate
  if (typeof tpl === 'string' && tpl.trim()) {
    if (!hasTitleVar(tpl)) add('template_without_title', 'error', 'titleTemplate', `The title template "${tpl}" has no {title}: every page would get the same title.`, 'Use {title}, e.g. "{title} {sep} {siteName}".')
    const bad = unknownVariables(tpl)
    if (bad.length) add('unknown_template_variable', 'error', 'titleTemplate', `Unknown template variable${bad.length === 1 ? '' : 's'}: ${bad.map((b) => `{${b}}`).join(', ')}.`, `Use ${TEMPLATE_VARS.map((v) => `{${v}}`).join(', ')}.`)
  }
  ;(Array.isArray(raw?.types) ? raw.types : []).forEach((x, i) => {
    if (!isObj(x)) return
    const bad = unknownVariables(x.titleTemplate)
    if (bad.length) add('unknown_template_variable', 'error', `types[${i}].titleTemplate`, `Unknown template variable${bad.length === 1 ? '' : 's'} in the ${x.type ?? ''} template: ${bad.map((b) => `{${b}}`).join(', ')}.`, `Use ${TEMPLATE_VARS.map((v) => `{${v}}`).join(', ')}.`)
    if (typeof x.titleTemplate === 'string' && x.titleTemplate.trim() && !hasTitleVar(x.titleTemplate)) add('template_without_title', 'error', `types[${i}].titleTemplate`, `The ${x.type ?? ''} title template has no {title}.`, 'Use {title}, e.g. "{title} {sep} {siteName}".')
    const d = imageDims(x.image)
    if (d && (d.width < SHARE_IMAGE.width || d.height < SHARE_IMAGE.height)) add('image_too_small', 'warning', `types[${i}].image`, `The ${x.type ?? ''} share image is ${d.width} × ${d.height} px.`, `Use at least ${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px.`)
  })
  const seen = new Map()
  ;(Array.isArray(raw?.pages) ? raw.pages : []).forEach((x, i) => {
    if (!isObj(x)) return
    const problem = pageRouteProblem(x.route)
    if (problem) return add('page_route_invalid', 'error', `pages[${i}].route`, `App route ${i + 1}: ${problem}.`, 'Use the path the website serves without the language prefix (/contact), or a pathnames key.')
    const r = normalizeRoute(x.route)
    if (seen.has(r)) add('page_route_duplicate', 'warning', `pages[${i}].route`, `${r} is listed twice; the first entry (${seen.get(r) + 1}) wins.`, 'Remove the duplicate or merge the two entries.')
    else seen.set(r, i)
    const d = imageDims(x.image)
    if (d && (d.width < SHARE_IMAGE.width || d.height < SHARE_IMAGE.height)) add('image_too_small', 'warning', `pages[${i}].image`, `The share image of ${r} is ${d.width} × ${d.height} px.`, `Use at least ${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px.`)
  })
  if (!site.image) add('missing_image', 'warning', 'image', 'There is no default share image: pages without their own image share without a picture.', `Pick a ${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px image.`)
  else {
    const d = imageDims(site.image)
    if (d && (d.width < SHARE_IMAGE.width || d.height < SHARE_IMAGE.height)) add('image_too_small', 'warning', 'image', `The share image is ${d.width} × ${d.height} px; social networks show small images as thumbnails.`, `Use at least ${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px.`)
  }
  if (!site.logo) add('missing_logo', 'info', 'logo', 'There is no logo for the Organization markup.', `Add a square logo of at least ${LOGO_MIN} × ${LOGO_MIN} px.`)
  else {
    const d = imageDims(site.logo)
    if (d && (d.width < LOGO_MIN || d.height < LOGO_MIN)) add('logo_too_small', 'warning', 'logo', `The logo is ${d.width} × ${d.height} px; Google needs at least ${LOGO_MIN} × ${LOGO_MIN} px.`, 'Upload a larger logo.')
  }
  if (raw?.xHandle && !site.xHandle) add('x_handle_format', 'warning', 'xHandle', `"${raw.xHandle}" is not an X handle.`, 'Use the form @acme.')
  return issues
}

// ------------------------------------------------------------------ where a value comes from

const SITE_FIELDS = {
  siteName: 'Site name', alternateName: 'Alternate name', tagline: 'Tagline', titleTemplate: 'Title template', separator: 'Separator',
  description: 'Description', image: 'Share image', xHandle: 'X handle', robots: 'Robots defaults', logo: 'Logo',
}
const PAGE_FIELDS = { title: 'Meta title', description: 'Meta description', image: 'Share image', noIndex: 'Hide from search engines' }
const TYPE_FIELDS = { titleTemplate: 'Title template', archiveTitle: 'Archive title', archiveDescription: 'Archive description', image: 'Share image', noIndex: 'Hide from search engines', noIndexArchive: 'Hide the archive', ogType: 'Open Graph type' }
const DOC_FIELDS = {
  'seo.metaTitle': 'Meta title', 'seo.metaDescription': 'Meta description', 'seo.ogTitle': 'Social title', 'seo.ogDescription': 'Social description',
  'seo.ogImage': 'Social image', 'seo.twitterImage': 'X image', 'seo.twitterCard': 'X card', 'seo.canonical': 'Canonical URL', 'seo.robots': 'Robots',
}

/** "mainImage" → "Main image". */
const humanize = (f) => { const s = String(f).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase(); return s ? s[0].toUpperCase() + s.slice(1) : s }

/**
 * A human label for a source (`{ level, field, type? }`) such as "Site settings › SEO › Content types › Post › Title
 * template". `settingsTitle` names the settings type, `typeTitle(type)` a document type.
 */
export function sourceLabel(src, { settingsTitle = 'Site settings', typeTitle = (t) => t } = {}) {
  if (!src) return ''
  const fieldOf = (map, path) => map[path.split('.').pop()] ?? path
  const parts = (map) => String(src.field).split('+').map((p) => fieldOf(map, p.trim())).join(' + ')
  switch (src.level) {
    case 'document': {
      if (src.featured) return src.field === 'featuredImage' ? 'This page › Featured image' : `This page › Featured image (${humanize(src.field)})` // 0.43 (TES-413)
      if (['title', 'name', 'headline', 'heading'].includes(src.field)) return 'The document title'
      // A per-language text's path ends with its locale (0.44, TES-421): `seo.metaTitle.sk` is "Meta title (SK)".
      const lang = /^\w+\.\w+\.([a-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})*)$/.exec(src.field)?.[1]
      const field = lang ? src.field.slice(0, -(lang.length + 1)) : src.field
      const seo = Object.keys(DOC_FIELDS).find((k) => field.endsWith(k.slice(3)) && field.split('.').length === 2)
      if (seo) return `This page › SEO › ${DOC_FIELDS[seo]}${lang ? ` (${lang.toUpperCase()})` : ''}`
      const m = /^(\w+)\[\d+\]/.exec(src.field)
      return m ? `This page › ${humanize(m[1])} (first paragraph)` : `This page › ${humanize(src.field)}`
    }
    case 'type': return `${settingsTitle} › SEO › Content types › ${typeTitle(src.type)} › ${fieldOf(TYPE_FIELDS, src.field)}`
    case 'page': return `${settingsTitle} › SEO › App routes › ${src.route} › ${fieldOf(PAGE_FIELDS, src.field)}`
    case 'site': return `${settingsTitle} › SEO › ${parts(SITE_FIELDS)}`
    case 'settings': return `${settingsTitle} › ${parts(SITE_FIELDS)}`
    case 'schema': return `The ${typeTitle(src.type)} type's title`
    case 'route': return src.field === 'canonical' ? 'The page URL' : src.field === 'tag' ? 'The page language' : src.route ? `The route name (${src.route})` : 'The route'
    case 'options': return `Settings › Modules & plugins › SEO › Configure › ${src.field}`
    default: return src.field === 'titleTemplate' ? `The built-in title template (${DEFAULT_TEMPLATE})` : 'Built-in default'
  }
}
