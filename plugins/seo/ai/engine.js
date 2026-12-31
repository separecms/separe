// The AI visibility engine: reads published content through the plugin context (ctx.content, with the caller's permissions)
// and builds llms.txt, Markdown pages, JSON-LD, robots rules and audits. Routes and MCP tools are thin wrappers.
//
// Privacy rule: only documents with a public URL are ever exposed. URLs come from the route index through GROQ's
// separe::url(), and the route index never indexes private types, so leads, form submissions and other private
// documents cannot reach llms.txt or a Markdown page, whatever a section filter says. Referenced documents contribute
// only their URL, except the author, which must be one of the `authorTypes` and contributes only its entity fields.
// The website asks with its own token, which may read more than a visitor: published content is always read as the
// public sees it (query(), `visibility: 'public'`), without private documents and private fields, for every caller.
import { SeoError } from '../server/error.js'
import { hiddenTypes, siteMeta } from '../server/service.js'
import { loadSiteDefaults } from '../server/site.js'
import { TITLE_KEYS, robotsOf, seoOf } from '../studio/lib/extract.js'
import { resolveSettings } from '../studio/lib/settings.js'
import { correctionsMarkdown, documentToMarkdown, escapeMarkdown } from './markdown.js'
import { decodeEntities } from '../studio/ai/lib/llms.js'
import { findAnswerBlocks, pageJsonLd } from '../studio/ai/lib/jsonld.js'
import { citationReadiness } from '../studio/ai/lib/readiness.js'
import { botGroups, categoryPolicy, firewallConflicts, firewallPresets, firewallRules, robotsRules, robotsTxt, CATALOGUE_VERSION } from './bots.js'
import { isObj, localized, oneLine, pick, plainText, typeLabel, words } from '../studio/ai/lib/text.js'

const MAX_DOCS = 2000
const ORDER = /^[A-Za-z_][\w.]*(?:\s+(?:asc|desc))?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+(?:asc|desc))?)*$/i
const SYSTEM_TYPE = /^(separe|sanity|system)\./

// ------------------------------------------------------------------------------------------------ site context

/**
 * The site a request is about: its id, name, base URL, languages and the AI visibility settings for it (the
 * perSite options llmsSiteName, summary, notes, aiTraining and aiSearch through ctx.siteOptions; TES-327).
 * `site` defaults to the project's first site; `origin` (the website's own origin) is used when the site has no URL.
 */
export function siteOf(ctx, { site, lang, origin } = {}) {
  const s = ctx.project.settings ?? {}
  const sites = Array.isArray(s.sites) ? s.sites : []
  const chosen = site ? sites.find((x) => x.id === site) : sites[0]
  if (site && !chosen) throw new SeoError(404, 'seo_unknown_site', `Unknown site "${site}"`, `Sites of this project: ${sites.map((x) => x.id).join(', ') || 'none (omit ?site=)'}`)
  // The project's languages (settings.i18n); a site narrows them and sets its own default with sites[i].i18n.
  const all = Array.isArray(s.i18n?.languages) ? s.i18n.languages : []
  const own = chosen?.i18n ?? {}
  const i18n = { ...(s.i18n ?? {}), ...own }
  const langList = all.filter((l) => l?.enabled !== false).map((l) => l.id)
  const languages = Array.isArray(own.languages) && own.languages.length ? langList.filter((l) => own.languages.includes(l)) : langList
  const defaultLanguage = languages.includes(i18n.defaultLanguage) ? i18n.defaultLanguage : languages[0] ?? s.i18n?.defaultLanguage ?? 'en'
  const locales = all.map((l) => l.id)
  const geo = typeof ctx.siteOptions === 'function' ? ctx.siteOptions(chosen?.id) : ctx.options ?? {}
  const base = String(chosen?.url || origin || '').replace(/\/+$/, '')
  return {
    id: chosen?.id ?? null, name: geo.llmsSiteName || chosen?.name || ctx.project.name, defaultName: chosen?.name || ctx.project.name, baseUrl: /^https?:\/\//i.test(base) ? base : '',
    lang: lang && languages.includes(lang) ? lang : defaultLanguage, languages, defaultLanguage, locales,
    routedTypes: Object.keys(isObj(s.i18n?.permalinks) ? s.i18n.permalinks : {}),
    summary: geo.summary ?? '', notes: geo.notes ?? '',
    policy: { training: geo.aiTraining === 'disallow' ? 'disallow' : 'allow', search: geo.aiSearch === 'disallow' ? 'disallow' : 'allow' },
  }
}

const loc = (site) => ({ lang: site.lang, locales: site.locales, fallback: site.defaultLanguage })

/** Absolute URL of a path from separe::url (which is already absolute for other origins). */
export function absolute(site, path) {
  if (!path) return null
  if (/^https?:\/\//i.test(path)) return path
  return site.baseUrl ? `${site.baseUrl}${path}` : path
}

/** The Markdown twin of a page URL (llmstxt.org: `page.md`, and `index.md` for a directory URL). */
export function markdownUrl(url) {
  if (!url) return null
  const [base, rest = ''] = url.split(/(?=[?#])/)
  return `${base.endsWith('/') ? `${base}index.md` : `${base}.md`}${rest}`
}

/** Normalize a requested path: strip the origin, query, a `.md` suffix and `/index`; keep a leading slash. */
export function normalizePath(p) {
  let s = String(p ?? '').trim()
  try { if (/^https?:\/\//i.test(s)) s = new URL(s).pathname } catch { /* keep */ }
  s = s.split(/[?#]/)[0]
  try { s = decodeURI(s) } catch { /* keep */ }
  s = s.replace(/\/index\.md$/, '/').replace(/\.md$/, '')
  if (!s.startsWith('/')) s = `/${s}`
  return s.length > 1 ? s.replace(/\/+$/, '') : s
}

// ------------------------------------------------------------------------------------------------ reading content

function query(ctx, q, params, perspective = 'published') {
  if (!ctx.content) throw new SeoError(400, 'seo_no_dataset', 'This call needs a dataset', 'Pass ?dataset= or use the project default dataset')
  return perspective === 'published' ? ctx.content.query(q, params, perspective, { visibility: 'public' }) : ctx.content.query(q, params, perspective)
}

const excludedFlag = (doc) => pick(doc, 'geo.exclude') === true
/**
 * Is a document `noindex`, read like its page's robots tag (resolvePage()): the document's own SEO switch in the
 * project's SEO field, or its content type in the site defaults (`seoSite.types[].noIndex`, while the search part is on)?
 * One reader per site and call.
 */
function noindexReader(ctx, site) {
  const settings = resolveSettings(ctx.options, site.id ?? undefined)
  const hidden = ctx.parts.search ? hiddenTypes(ctx, loadSiteDefaults(ctx, settings, { site: site.id ?? undefined, perspective: 'published' }), site.id ?? undefined) : null
  return (doc) => robotsOf(seoOf(doc, settings.seoField)).noIndex || !!hidden?.page(doc._type, String(doc._id).replace(/^drafts\./, ''))
}

/** Documents of `types` matching `filter`, each with its URL in the site's language; documents without one are left out. */
export function routedDocs(ctx, site, { types, filter, order, perspective = 'published', excluded } = {}) {
  const list = (types?.length ? types : site.routedTypes).filter((t) => !SYSTEM_TYPE.test(t))
  if (!list.length) return []
  if (order && !ORDER.test(order)) throw new SeoError(422, 'seo_invalid_section', `Invalid order "${order}"`, 'Use field names with asc/desc, e.g. "publishedAt desc"')
  const where = `_type in $types${filter ? ` && (${filter})` : ''}`
  const q = `*[${where}] | order(${order || '_updatedAt desc'}) [0...${MAX_DOCS}] { ..., "__url": separe::url(_id, $lang, $site) }`
  let rows
  try { rows = query(ctx, q, { types: list, lang: site.lang, site: site.id }, perspective) } catch (e) {
    if (e instanceof SeoError) throw e
    throw new SeoError(422, 'seo_invalid_section', `The section query failed: ${e.message}`, 'Check the section filter: a GROQ condition such as _type == "post" && featured == true')
  }
  const out = []
  const noindexed = noindexReader(ctx, site)
  /** Why a routed document stays out of llms.txt: `excluded` (geo.exclude), `noindex` (SEO), or null. */
  const leftOut = (doc) => (excludedFlag(doc) ? 'excluded' : noindexed(doc) ? 'noindex' : null)
  for (const d of Array.isArray(rows) ? rows : []) {
    if (!isObj(d)) continue
    const { __url, ...doc } = d
    if (typeof doc._lang === 'string' && doc._lang !== site.lang) continue // document-level translations: one member per language
    if (!__url) { excluded?.push({ id: doc._id, type: doc._type, title: basics(ctx, doc, site).title, reason: 'no_url' }); continue }
    const why = leftOut(doc)
    if (why) { excluded?.push({ id: doc._id, type: doc._type, title: basics(ctx, doc, site).title, reason: why, url: absolute(site, __url) }); continue }
    out.push({ doc, path: __url, url: absolute(site, __url) })
  }
  return out
}

/** One document with its URL, by id or by its public path (in any of the site's languages). */
export function findDocument(ctx, site, { id, path, perspective = 'published' }) {
  if (!id && !path) throw new SeoError(400, 'bad_request', 'Pass ?path= (the page path) or ?id= (the document id)', 'e.g. ?path=/blog/hello')
  if (id) {
    const base = String(id).replace(/^drafts\./, '')
    const d = query(ctx, '*[_id == $id][0]{ ..., "__url": separe::url(_id, $lang, $site) }', { id: base, lang: site.lang, site: site.id }, perspective)
    const found = isObj(d) ? d : perspective === 'drafts' ? query(ctx, '*[_id == $id][0]{ ..., "__url": separe::url(_id, $lang, $site) }', { id: `drafts.${base}`, lang: site.lang, site: site.id }, perspective) : null
    if (!isObj(found)) throw new SeoError(404, 'not_found', `Document ${base} not found`, perspective === 'published' ? 'Only published documents with a public URL have a Markdown version' : undefined)
    const { __url, ...doc } = found
    // A translation is its own document: its URL and texts are those of its language, whatever the call asks for.
    if (typeof doc._lang === 'string' && doc._lang !== site.lang && site.languages.includes(doc._lang)) return findDocument(ctx, { ...site, lang: doc._lang }, { id, perspective })
    if (!__url) {
      // A document routed on another site of the project: name it (a missing ?site= is the usual cause).
      const others = (Array.isArray(ctx.project.settings?.sites) ? ctx.project.settings.sites : []).map((x) => x?.id).filter((x) => x && x !== site.id)
      const on = others.filter((s) => query(ctx, '*[_id == $id][0]{ "u": separe::url(_id, $lang, $site) }.u', { id: found._id, lang: typeof found._lang === 'string' ? found._lang : site.lang, site: s }, perspective))
      throw new SeoError(404, 'seo_not_routable', `Document ${base} has no public URL${site.id ? ` on site "${site.id}"` : ''}`,
        on.length ? `It has one on site ${on.map((s) => `"${s}"`).join(', ')}: pass site=${on[0]}` : 'Give its type a permalink pattern (Settings › Languages & URLs) and publish it')
    }
    return { doc, path: __url, url: absolute(site, __url), site }
  }
  const want = normalizePath(path)
  // Plugin API 2: the route index resolves the path (previous paths and every language included) in one lookup.
  if (ctx.routes) {
    const r = ctx.routes.resolve({ path: want, ...(site.id ? { site: site.id } : {}) }, { perspective })
    if (r?.status === 200 && r.kind === 'document' && r.id) {
      const lang = site.languages.includes(r.lang) ? r.lang : site.lang
      return findDocument(ctx, { ...site, lang }, { id: r.id, perspective })
    }
    // The index has every routed document's paths: a path it does not resolve to a document is not one. TES-739: the
    // scan below reads every document of the routed types, once per language, and stays for servers without the index.
    throw new SeoError(404, 'not_found', `No published page at ${want}`, 'Use the path the website serves, e.g. /blog/hello (with or without .md)')
  }
  const langs = [site.lang, ...site.languages.filter((l) => l !== site.lang)]
  for (const lang of langs) {
    const s = { ...site, lang }
    const rows = query(ctx, '*[_type in $types]{ _id, _lang, "__url": separe::url(_id, $lang, $site) }', { types: site.routedTypes, lang, site: site.id }, perspective)
    const hit = (Array.isArray(rows) ? rows : []).find((r) => r?.__url && normalizePath(r.__url) === want && (typeof r._lang !== 'string' || r._lang === lang))
    if (hit) return findDocument(ctx, s, { id: hit._id, perspective })
  }
  throw new SeoError(404, 'not_found', `No published page at ${want}`, 'Use the path the website serves, e.g. /blog/hello (with or without .md)')
}

/**
 * TES-569: the people of a document, read like the core reads them (ctx.schema.authorsOf: the type's byline, else its
 * single author field; the `authorField` option names that field for types without a byline). `authors` are the
 * entities of role "author" in byline order (null: deleted, unpublished, not public or not one of the people types),
 * `others` the other credits ({ role, roleTitle, entity }). An inline author object (not a reference) is its own entity.
 * `field` is where the people are; `ref` says whether the document names anyone.
 */
export function creditsOf(ctx, doc, site, perspective = 'published') {
  const fallback = ctx.options?.authorField || undefined
  const authorship = ctx.schema?.authorship?.(doc._type, { fallback }) ?? null
  const field = authorship?.field ?? ctx.options?.authorField ?? 'author'
  const raw = doc[field]
  if (!authorship && isObj(raw) && !raw._ref) return { field, ref: true, authors: [raw.name ? raw : null], others: [] }
  // Servers without ctx.schema.authorsOf: the field's references, all authors.
  const credits = ctx.schema?.authorsOf ? ctx.schema.authorsOf(doc, { fallback })
    : (Array.isArray(raw) ? raw : [raw]).map((v) => (isObj(v) ? v._ref : typeof v === 'string' ? v : null)).filter(Boolean).map((ref) => ({ ref: String(ref).replace(/^drafts\./, ''), role: 'author', roleTitle: 'Author' }))
  if (!credits.length) return { field, ref: false, authors: [], others: [] }
  const own = Array.isArray(ctx.options?.authorTypes) && ctx.options.authorTypes.length ? ctx.options.authorTypes : null
  const types = own ?? [...new Set(['author', 'person', ...(authorship?.to ?? [])])]
  const rows = query(ctx, '*[_id in $ids && _type in $types]{ _id, _type, name, title, jobTitle, url, sameAs, knowsAbout, entity, "__url": separe::url(_id, $lang, $site) }', { ids: [...new Set(credits.map((c) => c.ref))], types, lang: site.lang, site: site.id }, perspective)
  const byId = new Map((Array.isArray(rows) ? rows : []).filter(isObj).map(({ _id, __url, ...e }) => [_id, { ...e, ...(e.url ? {} : __url ? { url: absolute(site, __url) } : {}) }]))
  const entity = (ref) => byId.get(ref) ?? null
  return {
    field, ref: true,
    authors: credits.filter((c) => c.role === 'author').map((c) => entity(c.ref)),
    others: credits.filter((c) => c.role !== 'author').map((c) => ({ role: c.role, roleTitle: c.roleTitle, entity: entity(c.ref) })),
  }
}

/** "A", "A and B", "A, B and C". */
const andList = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

/**
 * TES-569: a page's byline in words, "By A and B. Photos: C. Editing: D." (people who cannot be read are left out;
 * roles in byline order). Empty without readable people.
 */
export function bylineText(credits, site) {
  const name = (e) => (e ? oneLine(plainText(localized(e.name ?? e.title, site.lang, loc(site)) ?? '')) : '')
  const authors = credits.authors.map(name).filter(Boolean)
  const roles = new Map()
  for (const c of credits.others) {
    const n = name(c.entity)
    if (!n) continue
    if (!roles.has(c.roleTitle)) roles.set(c.roleTitle, [])
    roles.get(c.roleTitle).push(n)
  }
  return [authors.length ? `By ${andList(authors)}.` : '', ...[...roles].map(([title, names]) => `${title}: ${andList(names)}.`)].filter(Boolean).join(' ')
}

/** URLs of every document referenced in a document (internal links, references); only routable ones resolve. */
function linkResolver(ctx, doc, site, perspective) {
  const refs = new Set()
  const visit = (v, depth) => {
    if (depth > 8 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return }
    if (typeof v._ref === 'string') refs.add(v._ref.replace(/^drafts\./, ''))
    for (const x of Object.values(v)) visit(x, depth + 1)
  }
  visit(doc, 0)
  const urls = new Map()
  const titles = new Map()
  if (refs.size) {
    // The published, public view: a mentioned document the website may not show has no row, so no title and no URL.
    const rows = query(ctx, '*[_id in $ids]{ ..., "u": separe::url(_id, $lang, $site) }', { ids: [...refs], lang: site.lang, site: site.id }, perspective)
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r?.u) urls.set(r._id, absolute(site, r.u))
      const title = r?.u ? titleText(ctx, r, site) : ''
      if (title) titles.set(r._id, title) // only pages with a public URL: a title never leaves the CMS for a document the website does not show
    }
  }
  const resolve = (def) => {
    const ref = def?.reference?._ref ?? def?._ref ?? def?.internal?._ref
    if (typeof ref === 'string') return urls.get(ref.replace(/^drafts\./, '')) ?? null
    return typeof def?.href === 'string' ? def.href : null
  }
  /** A mention ({ _type: "mention", _ref }) as Markdown: a link to the page; nothing when the page has no public URL. */
  resolve.mention = (node) => {
    const id = typeof node?._ref === 'string' ? node._ref.replace(/^drafts\./, '') : ''
    const title = titles.get(id)
    if (!title) return ''
    const url = urls.get(id)
    return url ? `[${escapeMarkdown(title)}](${url})` : escapeMarkdown(title)
  }
  return resolve
}

// ------------------------------------------------------------------------------------------------ per-page outputs

const fieldOpts = (ctx) => ({
  summaryField: ctx.options?.summaryField || 'summary',
  publishedField: ctx.options?.publishedField || 'publishedAt',
  authorField: ctx.options?.authorField || 'author',
})

/** The title of a document in the site's language as one line of text ('' when it has none): the SEO part's rule (titleOf()). */
function titleText(ctx, doc, site) {
  for (const k of [...TITLE_KEYS, ctx.schema?.titleField?.(doc._type)]) {
    const t = k ? oneLine(plainText(localized(doc[k], site.lang, loc(site)) ?? '')) : ''
    if (t) return t
  }
  return ''
}

/** Title, summary and dates of a document in the site's language. */
export function basics(ctx, doc, site) {
  const o = loc(site)
  const f = fieldOpts(ctx)
  // Titles and summaries are plain text: HTML entities from imports (`&amp;`) are decoded.
  const title = oneLine(decodeEntities(titleText(ctx, doc, site))) || doc._id
  const summary = oneLine(plainText(pick(doc, f.summaryField, site.lang, o) ?? '') || plainText(pick(doc, 'excerpt', site.lang, o) ?? '') || plainText(pick(doc, 'description', site.lang, o) ?? '') || plainText(pick(doc, 'seo.metaDescription', site.lang, o) ?? ''))
  const published = pick(doc, f.publishedField, site.lang, o) ?? doc._createdAt
  return { title, summary: decodeEntities(summary), datePublished: typeof published === 'string' ? published : undefined, dateModified: doc._updatedAt }
}

/** The Markdown version of one page (`force`: also when Markdown pages are off, for llms-full.txt). */
export function pageMarkdown(ctx, ref, { force = false } = {}) {
  if (ctx.options?.markdown === false && !force) throw new SeoError(404, 'seo_markdown_off', 'Markdown pages are turned off for this project', 'Turn on the plugin option "markdown"')
  const siteIn = siteOf(ctx, ref)
  const { doc, url, site } = findDocument(ctx, siteIn, ref)
  const b = basics(ctx, doc, site)
  const credits = creditsOf(ctx, doc, site)
  const f = fieldOpts(ctx)
  const perType = (Array.isArray(ctx.options?.markdownFields) ? ctx.options.markdownFields : []).find((x) => x?.type === doc._type)
  // TES-569: every author in the front matter ("A and B"), the whole byline under the summary.
  const authorNames = credits.authors.filter(Boolean).map((e) => oneLine(plainText(localized(e.name ?? e.title, site.lang, loc(site)) ?? ''))).filter(Boolean)
  const links = linkResolver(ctx, doc, site, 'published')
  // A paid article: the title, the summary and the byline. The website shows the rest to who paid; an agent has not.
  const paid = doc.isAccessibleForFree === false
  // TES-567: the corrections log (options.corrections) ends the page instead of mixing into the body.
  const log = ctx.schema?.type?.(doc._type)?.options?.corrections?.field
  const markdown = documentToMarkdown(paid ? {} : log ? { ...doc, [log]: undefined } : doc, {
    ...loc(site), title: b.title, summary: b.summary, fields: perType?.fields, byline: bylineText(credits, site),
    skip: [f.summaryField, f.publishedField, f.authorField, credits.field, 'excerpt', 'description', 'heading', 'mainImage', 'image', 'featuredImage', 'parent', 'category', 'categories', 'tags'],
    meta: { url, lang: site.lang, type: doc._type, datePublished: b.datePublished, dateModified: b.dateModified, author: authorNames.length ? andList(authorNames) : undefined, ...(paid ? { isAccessibleForFree: false } : {}) },
    linkUrl: links, types: { mention: links.mention },
  }) + (log && !paid ? correctionsMarkdown(doc[log]) : '')
  return { id: doc._id, type: doc._type, url, markdownUrl: markdownUrl(url), lang: site.lang, markdown, updatedAt: doc._updatedAt }
}

/**
 * The site identity as an Article publisher (TES-354): `{ '@type', '@id', name, url, logo }`, or null when the search
 * part is off, the site has no name, or it fails.
 */
export function seoPublisher(ctx, { site, lang } = {}) {
  try {
    if (!ctx.parts.search) return null
    const data = siteMeta(ctx, { site, lang })
    const who = isObj(data?.identity) ? data.identity : null
    if (!who?.name) return null
    return { '@type': who['@type'] ?? 'Organization', ...(who['@id'] ? { '@id': who['@id'] } : {}), name: who.name, ...(who.url ? { url: who.url } : {}), ...(who.logo ? { logo: who.logo } : {}) }
  } catch (e) {
    ctx.log?.warn?.(`The SEO site identity is left out of the Article publisher: ${e?.message ?? e}`)
    return null
  }
}

/**
 * JSON-LD for one page: Article with author and publisher, plus FAQPage and HowTo. `ref.publisher` is the publisher
 * node (seoPublisher()); without one the Article has no publisher.
 */
export function pageJsonLdFor(ctx, ref) {
  const siteIn = siteOf(ctx, ref)
  const { doc, url, site } = findDocument(ctx, siteIn, ref)
  const b = basics(ctx, doc, site)
  const credits = creditsOf(ctx, doc, site)
  const { faqs, howTos } = findAnswerBlocks(doc)
  const jsonLd = pageJsonLd({ ...b, url, lang: site.lang, authors: credits.authors.filter(Boolean), credits: credits.others.filter((c) => c.entity), publisher: isObj(ref.publisher) ? ref.publisher : null, faqs, howTos }, loc(site))
  return { id: doc._id, url, jsonLd }
}

// ------------------------------------------------------------------------------------------------ robots

/**
 * Robots rules for AI crawlers (Next MetadataRoute.Robots shape), the robots.txt text, the firewall presets that enforce
 * the same policy (TES-331: ai-training, ai-search), log rules that count the allowed groups, firewall conflicts, and the bots of each group (`groups`: tokens and user
 * agents; the Studio module reads them here instead of importing the catalogue).
 */
export function robots(ctx, ref = {}, firewall) {
  const site = siteOf(ctx, ref)
  const rules = robotsRules(site.policy)
  const json = { rules }
  return {
    site: site.id, policy: { ...site.policy, user: 'allow' }, catalogueVersion: CATALOGUE_VERSION, groups: botGroups(),
    robots: json, robotsTxt: robotsTxt(json), firewallPresets: firewallPresets(site.policy), firewallRules: firewallRules(site.policy),
    conflicts: firewall ? firewallConflicts(site.policy, firewall) : [],
  }
}

// ------------------------------------------------------------------------------------------------ audits

/** Citation readiness of one document (drafts perspective by default: what the editor sees). */
export function auditDocument(ctx, ref, firewall) {
  const perspective = ref.perspective === 'published' ? 'published' : 'drafts'
  const site = siteOf(ctx, ref)
  const base = String(ref.id ?? '').replace(/^drafts\./, '')
  if (!base) throw new SeoError(400, 'bad_request', 'Pass the document id', 'e.g. { "id": "post-hello" }')
  const raw = query(ctx, '*[_id == $id][0]{ ..., "__url": separe::url(_id, $lang, $site) }', { id: base, lang: site.lang, site: site.id }, perspective)
  if (!isObj(raw)) throw new SeoError(404, 'not_found', `Document ${base} not found`)
  const { __url, ...doc } = raw
  const credits = creditsOf(ctx, doc, site, perspective)
  const url = absolute(site, __url)
  const facts = {
    url: url ?? null, markdownUrl: url && ctx.options?.markdown !== false ? markdownUrl(url) : null,
    // TES-569: the lead author is checked for profile links; authorField is where the people are (a byline or a reference).
    // TES-688: "named" means a credit with the role author (a byline of photo credits alone names no author), the same
    // reading as the SEO plugin's author check; with SEO on, a type with an authorship field has its missing author
    // reported there (authorBySeo), not twice.
    authorRef: credits.authors.length > 0, author: credits.authors.length ? credits.authors[0] ?? null : undefined, authorField: credits.field,
    authorBySeo: seoChecksAuthor(ctx, doc), noindex: excludedFlag(doc) || noindexReader(ctx, site)(doc),
    searchAllowed: categoryPolicy(site.policy, 'search') === 'allow', firewallWarnings: firewall ? firewallConflicts(site.policy, firewall) : [],
    origin: site.baseUrl || undefined,
  }
  const r = citationReadiness(doc, { ...loc(site), ...fieldOpts(ctx), freshnessMonths: ctx.options?.freshnessMonths }, facts)
  // `facts` let the Studio panel re-run the checks on the live document as the editor types.
  return { id: base, type: doc._type, lang: site.lang, url, perspective, ...r, facts }
}

/**
 * TES-688: whether the SEO plugin reports a missing author for this document: SEO is on in the project and the type has
 * an authorship field (ctx.schema.authorship, the core's reading: a byline, options.byline, or a reference named author).
 * The SEO analysis is where an editor looks first (its tab carries the score; its site audit is the first tab of the SEO
 * page), so the readiness check then skips the missing author instead of reporting it a second time.
 */
function seoChecksAuthor(ctx, doc) {
  try { return ctx.parts.search && !!ctx.schema?.authorship?.(doc._type) } catch { return false }
}

/** Readiness of every routed document of a site, worst first. */
export function auditSite(ctx, ref = {}, firewall) {
  const site = siteOf(ctx, ref)
  const limit = Math.min(Math.max(1, Number(ref.limit) || 50), 500)
  const docs = routedDocs(ctx, site, { types: ref.type ? [ref.type] : undefined })
  const rows = docs.slice(0, limit).map(({ doc, url }) => {
    const a = auditDocument(ctx, { ...ref, id: doc._id, perspective: 'published' }, firewall)
    return { id: doc._id, type: doc._type, title: basics(ctx, doc, site).title, url, score: a.score, ready: a.ready, issues: a.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => c.id) }
  }).sort((a, b) => a.score - b.score)
  const avg = rows.length ? Math.round(rows.reduce((n, r) => n + r.score, 0) / rows.length) : 0
  return { site: site.id, lang: site.lang, total: docs.length, audited: rows.length, averageScore: avg, ready: rows.filter((r) => r.ready).length, documents: rows }
}
