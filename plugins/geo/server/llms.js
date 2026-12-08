// The site llms.txt and llms-full.txt: resolves the configuration (studio/lib/llmsconfig.js) against published content
// and renders it (studio/lib/llms.js). Routes, MCP tools, the editor's live preview and dry runs all come through here;
// a preview of unsaved options runs the same code on a context with those options (withOptions).
import { assemble, buildLlmsFull, checkLlmsTxt, expandTemplate, languageName, plainLine, renderBlock, renderBody, renderHeader, renderSection } from '../studio/lib/llms.js'
import { BLOCK_TYPES, MODES, configOf, defaultBlocks, entryOf, headerOf, normalizeBlocks, validateLlmsConfig } from '../studio/lib/llmsconfig.js'
import { GeoError, basics, markdownUrl, pageMarkdown, routedDocs, siteOf } from './engine.js'
import { isObj, oneLine, pick, plainText, words } from '../studio/lib/text.js'

/** The perSite options of the manifest (test/plugin-geo-llms.test.ts keeps the list in sync). */
export const PER_SITE = ['training', 'search', 'siteName', 'summary', 'notes', 'customMarkdown']

/** A plugin context that reads other options (a preview or dry run of unsaved changes); everything else is shared. */
export function withOptions(ctx, options) {
  const o = Object.create(ctx)
  o.options = options
  o.siteOptions = (site) => {
    const out = { ...options }
    const e = site && Array.isArray(options.sites) ? options.sites.find((x) => isObj(x) && x.site === site) : null
    if (e) for (const k of PER_SITE) if (e[k] !== undefined && e[k] !== null && e[k] !== '') out[k] = e[k]
    return out
  }
  return o
}

/** The project's site ids and language ids, for validation. */
export function projectEnv(ctx) {
  const s = ctx.project.settings ?? {}
  const siteIds = (Array.isArray(s.sites) ? s.sites : []).map((x) => x?.id).filter(Boolean)
  const langs = Array.isArray(s.i18n?.languages) ? s.i18n.languages.map((l) => l.id) : []
  return { siteIds, languages: langs.filter(Boolean) }
}

/** The mode and the blocks in effect: generated mode (or no blocks yet) uses one section per routed type. */
export function effectiveBlocks(ctx, site) {
  const mode = MODES.includes(ctx.options?.llmsMode) ? ctx.options.llmsMode : 'generated'
  const configured = (normalizeBlocks(Array.isArray(ctx.options?.blocks) ? ctx.options.blocks : []) ?? []).filter((b) => isObj(b) && BLOCK_TYPES[b._type])
  if (mode === 'generated' || !configured.length) return { mode, blocks: defaultBlocks(site.routedTypes), defaults: true }
  return { mode, blocks: configured, defaults: false }
}

/**
 * The SEO plugin's site defaults for a site and language (`GET /plugins/seo/:pid/site` through ctx.plugins.call), or
 * null when SEO is off or fails: llms.txt is still served then.
 */
export async function seoSite(ctx, site) {
  try {
    if (!ctx.plugins?.enabled('seo')) return null
    const { data } = await ctx.plugins.call('seo', 'GET', `/${encodeURIComponent(ctx.project.id)}/site`, { query: { site: site.id ?? undefined, lang: site.lang } })
    return isObj(data) ? data : null
  } catch (e) {
    ctx.log?.warn?.(`The SEO site defaults are left out of llms.txt: ${e?.message ?? e}`)
    return null
  }
}

/** The (site, language) pairs one file lists: the requested one, every language of the site, or every site. */
function fileContexts(ctx, site) {
  const combine = ctx.options?.combine
  if (combine === 'languages' && site.languages.length > 1) return site.languages.map((l) => ({ ...site, lang: l }))
  if (combine === 'sites') {
    const ids = (ctx.project.settings?.sites ?? []).map((s) => s?.id).filter(Boolean)
    if (ids.length) {
      const out = []
      for (const id of ids) {
        const s = id === site.id ? site : siteOf(ctx, { site: id })
        for (const l of s.languages.length ? s.languages : [s.lang]) out.push({ ...s, lang: l })
      }
      return out
    }
    return site.languages.length > 1 ? site.languages.map((l) => ({ ...site, lang: l })) : [site]
  }
  return [site]
}

const loc = (site) => ({ lang: site.lang, locales: site.locales, fallback: site.defaultLanguage })

/** Entries of one generated section in one (site, language), pinned first, deduplicated against the whole file. */
function sectionEntries(ctx, fc, block, state) {
  const types = Array.isArray(block.types) && block.types.length ? block.types : undefined
  const filter = typeof block.filter === 'string' && block.filter.trim() ? block.filter.trim() : undefined
  const excluded = []
  let docs = []
  let error
  try {
    docs = routedDocs(ctx, fc, { types, filter, order: typeof block.order === 'string' && block.order.trim() ? block.order.trim() : undefined, excluded })
  } catch (e) {
    if (!(e instanceof GeoError)) throw e
    error = { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) }
  }
  const pins = (Array.isArray(state.cfg.entries) ? state.cfg.entries : []).filter((e) => isObj(e) && e.pin === true && (!e.lang || e.lang === fc.lang)).map((e) => e.id)
  const rank = (d) => { const i = pins.indexOf(d.doc._id); return i < 0 ? Infinity : i }
  docs = docs.map((d, i) => ({ ...d, i })).sort((a, b) => rank(a) - rank(b) || a.i - b.i)
  const limit = Math.min(Math.max(1, Number(block.limit) || 100), 500)
  const items = []
  let overLimit = 0
  for (const { doc, url } of docs) {
    const key = `${doc._id}|${fc.id ?? ''}|${fc.lang}`
    if (state.ids.has(key) || state.urls.has(url) || state.urls.has(markdownUrl(url))) continue
    if (items.length >= limit) { overLimit++; continue }
    state.ids.add(key)
    state.urls.add(url)
    state.urls.add(markdownUrl(url))
    const b = basics(ctx, doc, fc)
    const e = entryOf(state.cfg, doc._id, fc.lang)
    const own = typeof block.descriptionField === 'string' && block.descriptionField ? oneLine(plainText(pick(doc, block.descriptionField, fc.lang, loc(fc)) ?? '')) : ''
    const description = block.descriptions === false ? '' : (e?.description || words(own || b.summary, 30))
    items.push({
      id: doc._id, type: doc._type, lang: fc.lang, site: fc.id, title: plainLine(e?.title || b.title), url: ctx.options?.markdown === false ? url : markdownUrl(url), pageUrl: url,
      description: plainLine(description), pinned: e?.pin === true, overridden: !!(e?.title || e?.description), updatedAt: doc._updatedAt,
    })
  }
  for (const x of excluded) state.excluded.set(`${x.id}|${fc.id ?? ''}|${fc.lang}`, { ...x, lang: fc.lang, section: block._key })
  return { items, matched: docs.length, overLimit, error }
}

/**
 * The file's header: the configured name, summary and notes for the site and language (variants first). TES-702: what
 * the options leave empty comes from the SEO site defaults when SEO is on (`seo`: seoSite()): the site name for the
 * H1, the site description (else the tagline) for the summary. Then the H1 is the site's name.
 */
export function headerFor(site, cfg, seo = null) {
  const h = headerOf(cfg, { site: site.id, lang: site.lang, defaultLang: site.defaultLanguage })
  const seoTitle = plainLine(seo?.siteName ?? '')
  const seoSummary = plainLine(seo?.description || seo?.tagline || '')
  return { title: h.title || seoTitle || site.defaultName, summary: h.summary || seoSummary, notes: h.notes }
}

/** Does the header need the SEO site defaults (the options leave the H1 or the summary empty)? */
export function headerNeedsSeo(site, cfg) {
  const h = headerOf(cfg, { site: site.id, lang: site.lang, defaultLang: site.defaultLanguage })
  return !h.title || !h.summary
}

/** The language root of a site and language, absolute when the site has a URL (the homepage link of an empty file). */
function homeUrl(ctx, site) {
  let r = null
  try { r = ctx.routes?.resolve({ path: '/', ...(site.id ? { site: site.id } : {}), lang: site.lang }) ?? null } catch { r = null }
  const url = r?.status === 200 && typeof r.url === 'string' ? r.url : ''
  if (/^https?:\/\//i.test(url)) return url
  return site.baseUrl ? `${site.baseUrl}${url.startsWith('/') ? url : '/'}` : ''
}

const inScope = (b, site) => (!b.site || b.site === site.id) && (!b.lang || b.lang === site.lang)

/**
 * Build the site llms.txt. Returns the text plus everything the editor and agents show: the sections with their
 * entries, the documents left out and why, the checks, the mode and whether the default sections are in effect.
 * `force` builds it even when the option `llmsTxt` is off (previews).
 */
export async function buildLlms(ctx, ref = {}, { force = false } = {}) {
  if (ctx.options?.llmsTxt === false && !force) throw new GeoError(404, 'geo_llms_off', 'llms.txt is turned off for this project', 'Turn on the plugin option "llmsTxt" (AI visibility › llms.txt, or Settings › Modules & plugins › AI visibility › Configure › llms.txt)')
  const site = siteOf(ctx, ref)
  const cfg = configOf(ctx.options ?? {})
  const { mode, blocks, defaults } = effectiveBlocks(ctx, site)
  let seo
  const seoOnce = async () => (seo === undefined ? (seo = await seoSite(ctx, site)) : seo)
  const header = headerFor(site, cfg, headerNeedsSeo(site, cfg) ? await seoOnce() : null)
  const fcs = fileContexts(ctx, site)
  const many = fcs.length > 1
  const grouped = many && ctx.options?.languageLabels === 'sections'
  const sitesShown = new Set(fcs.map((f) => f.id)).size > 1
  const label = (fc, long) => {
    const lang = long ? languageName(fc.lang, site.lang) : String(fc.lang).toUpperCase()
    return sitesShown ? `${fc.defaultName}, ${lang}` : lang
  }
  const state = { cfg, ids: new Set(), urls: new Set(), excluded: new Map() }
  const needsIdentity = blocks.some((b) => inScope(b, site) && ((b._type === 'geoOrganization' && b.fromSeo !== false) || (b._type === 'geoCitation' && !String(b.name ?? '').trim())))
  const identity = needsIdentity ? ((await seoOnce())?.identity ?? null) : null
  const sections = []
  const resolved = [] // { block, parts }
  for (const b of blocks) {
    if (!inScope(b, site)) continue
    if (b._type === 'geoSection') {
      const parts = []
      const merged = { kind: 'section', key: b._key, title: b.title, intro: b.intro, optional: b.optional === true, items: [] }
      let matched = 0
      let overLimit = 0
      let error
      for (const fc of fcs) {
        const r = sectionEntries(ctx, fc, b, state)
        matched += r.matched
        overLimit += r.overLimit
        error = error ?? r.error
        if (grouped) parts.push({ kind: 'section', key: b._key, title: `${b.title} (${label(fc, true)})`, intro: parts.length ? undefined : b.intro, optional: b.optional === true, items: r.items })
        else merged.items.push(...(many ? r.items.map((i) => ({ ...i, title: `${i.title} (${label(fc, false)})` })) : r.items))
      }
      if (!grouped) parts.push(merged)
      resolved.push({ block: b, parts })
      const items = parts.flatMap((p) => p.items)
      sections.push({ key: b._key, kind: 'generated', title: b.title, optional: b.optional === true, full: b.full !== false, types: b.types ?? [], count: items.length, matched, overLimit, items, ...(error ? { error } : {}) })
    } else if (b._type === 'geoLinks') {
      const items = (Array.isArray(b.items) ? b.items : []).filter((i) => isObj(i) && String(i.url ?? '').trim()).map((i) => ({ title: plainLine(i.title) || i.url, url: String(i.url).trim(), description: plainLine(i.description) }))
        .filter((i) => { if (state.urls.has(i.url)) return false; state.urls.add(i.url); return true })
      resolved.push({ block: b, parts: [{ kind: 'section', key: b._key, title: b.title, intro: b.intro, optional: b.optional === true, items }] })
      sections.push({ key: b._key, kind: 'links', title: b.title, optional: b.optional === true, count: items.length, items })
    } else resolved.push({ block: b, parts: null })
  }
  const listed = sections.filter((s) => s.kind === 'generated').flatMap((s) => s.items)
  const updated = listed.reduce((m, i) => (i.updatedAt && i.updatedAt > m ? i.updatedAt : m), '') || null
  const env = {
    lang: site.lang, baseUrl: site.baseUrl, identity, updated,
    sitemapUrl: site.baseUrl ? `${site.baseUrl}/sitemap.xml` : '',
    fullUrl: ctx.options?.llmsFull === true && site.baseUrl ? `${site.baseUrl}/llms-full.txt` : '',
    markdown: ctx.options?.markdown !== false,
    languages: site.languages.length > 1 && site.baseUrl ? site.languages.map((l) => ({ id: l, url: `${site.baseUrl}/llms.txt${l === site.defaultLanguage ? '' : `?lang=${encodeURIComponent(l)}`}` })) : [],
  }
  for (const r of resolved) if (!r.parts) { const md = renderBlock(r.block, env); r.parts = md ? [{ kind: 'markdown', key: r.block._key, markdown: md }] : [] }
  const parts = resolved.flatMap((r) => r.parts)
  // TES-702: a file that lists no page (a site of app routes, or one homepage without a document) still links the homepage.
  const home = parts.some((p) => p.kind === 'section' && p.items?.length) ? '' : homeUrl(ctx, site)
  if (home) parts.push({ kind: 'section', key: 'homepage', title: 'Pages', items: [{ title: plainLine(header.title), url: home, description: '' }] })
  const preamble = assemble({ header, parts: parts.filter((p) => p.kind === 'markdown') })

  const issues = validateLlmsConfig(cfg, projectEnv(ctx)).map((i) => ({ ...i, source: 'config' }))
  for (const s of sections) if (s.error) issues.push({ level: 'error', code: s.error.code, message: `Section "${s.title}": ${s.error.message}`, path: `blocks.${s.key}`, source: 'section' })
  const template = mode === 'custom' ? customTemplate(cfg, site) : ''
  let text
  if (mode === 'custom' && template.trim()) {
    const values = {
      title: plainLine(header.title), summary: plainLine(header.summary), notes: String(header.notes ?? '').trim(), header: renderHeader(header),
      sections: renderBody(parts.filter((p) => p.kind === 'section')), updated: updated ? updated.slice(0, 10) : '', lang: site.lang, url: site.baseUrl,
    }
    for (const r of resolved) {
      const body = r.parts.length ? (r.parts[0].kind === 'section' ? r.parts.map(renderSection).filter(Boolean).join('\n\n') : r.parts[0].markdown) : ''
      values[`block:${r.block._key}`] = body
      if (BLOCK_TYPES[r.block._type]?.section) values[`section:${r.block._key}`] = body
    }
    const x = expandTemplate(template, values)
    text = x.text
    for (const u of x.unknown) issues.push({ level: 'warning', code: 'unknown_placeholder', message: `Unknown placeholder {{${u}}}. Use ${['title', 'summary', 'notes', 'header', 'sections', 'updated', 'lang', 'url'].map((p) => `{{${p}}}`).join(', ')}, {{section:<key>}} or {{block:<key>}} (keys: ${resolved.map((r) => r.block._key).join(', ') || 'none'})`, source: 'template' })
  } else text = assemble({ header, parts })
  issues.push(...checkLlmsTxt(text).map((i) => ({ ...i, source: 'format' })))
  const uniq = new Map(state.excluded)
  for (const k of state.ids) uniq.delete(k)
  return {
    site: site.id, lang: site.lang, mode, defaults, text, bytes: new TextEncoder().encode(text).length, header, preamble, updated,
    languages: fcs.map((f) => ({ site: f.id, lang: f.lang })), sections, excluded: [...uniq.values()].slice(0, 500), issues,
  }
}

/** The fully custom text of a site and language: the language variant, else the site's, else the project's. */
function customTemplate(cfg, site) {
  const variants = Array.isArray(cfg.variants) ? cfg.variants : []
  if (site.lang !== site.defaultLanguage) {
    const v = variants.find((x) => x.lang === site.lang && x.site === site.id) ?? variants.find((x) => x.lang === site.lang && !x.site)
    if (v?.customMarkdown) return v.customMarkdown
  }
  const e = (cfg.sites ?? []).find((x) => x.site === site.id)
  return e?.customMarkdown || cfg.customMarkdown || ''
}

/** The site's llms.txt with the counts per section and the documents left out (the classic preview). */
export async function llmsTxt(ctx, ref = {}) {
  const r = await buildLlms(ctx, ref)
  return {
    site: r.site, lang: r.lang, mode: r.mode, text: r.text,
    sections: r.sections.map((s) => ({ key: s.key, kind: s.kind, title: s.title, optional: s.optional, count: s.count, ...(s.error ? { error: s.error } : {}) })),
    excluded: r.excluded, issues: r.issues,
  }
}

/**
 * The site's llms-full.txt: a preamble (the llms.txt header and text blocks, or the whole llms.txt with
 * `fullPreamble: "index"`), then the Markdown of every page the sections list, within the size cap. Sections with
 * `full: false`, and optional sections unless `fullOptional`, stay out. Each page is reported with its size and status.
 */
export async function buildFull(ctx, ref = {}, { force = false } = {}) {
  if (ctx.options?.llmsFull !== true && !force) throw new GeoError(404, 'geo_llms_full_off', 'llms-full.txt is turned off for this project', 'Turn on the plugin option "llmsFull" (AI visibility › llms-full.txt; off by default: most agents prefer llms.txt plus Markdown pages)')
  const l = await buildLlms(ctx, ref, { force: true })
  const maxKb = Math.min(Math.max(16, Number(ctx.options?.fullMaxKb) || 1024), 8192)
  const pages = []
  const failed = []
  const sections = []
  for (const s of l.sections) {
    if (s.kind !== 'generated') continue
    const reason = s.full === false ? 'section_off' : s.optional && ctx.options?.fullOptional !== true ? 'optional' : null
    sections.push({ key: s.key, title: s.title, count: s.items.length, included: !reason, ...(reason ? { reason } : {}) })
    if (reason) continue
    for (const i of s.items) {
      try {
        const md = pageMarkdown(ctx, { id: i.id, site: i.site ?? undefined, lang: i.lang }, { force: true })
        pages.push({ id: i.id, type: i.type, title: i.title, url: i.pageUrl, section: s.key, markdown: md.markdown })
      } catch (e) {
        if (!(e instanceof GeoError)) throw e
        failed.push({ id: i.id, type: i.type, title: i.title, url: i.pageUrl, section: s.key, bytes: 0, status: 'failed', reason: e.code })
      }
    }
  }
  const preamble = ctx.options?.fullPreamble === 'index' ? l.text : l.mode === 'custom' ? renderHeader(l.header) : l.preamble
  const r = buildLlmsFull({ preamble, pages }, maxKb * 1024)
  return { site: l.site, lang: l.lang, text: r.text, bytes: r.bytes, maxBytes: maxKb * 1024, included: r.included, omitted: r.omitted, pages: [...r.pages, ...failed], sections }
}

/** Kept for callers of the 0.17 API: the llms-full.txt text and counts. */
export async function llmsFullTxt(ctx, ref = {}) {
  const r = await buildFull(ctx, ref)
  return { site: r.site, lang: r.lang, text: r.text, included: r.included, omitted: r.omitted }
}

/**
 * Test one generated section before saving it: how many published documents match its types and filter, how many it
 * lists (limit), which are left out and why, and the first titles. Errors in the filter or order come back as `error`.
 */
export function testSection(ctx, ref, block) {
  if (!isObj(block)) throw new GeoError(400, 'geo_bad_request', 'Pass the section: { "section": { "types": ["post"], "filter": "featured == true" } }')
  const site = siteOf(ctx, ref)
  const state = { cfg: configOf(ctx.options ?? {}), ids: new Set(), urls: new Set(), excluded: new Map() }
  const r = sectionEntries(ctx, site, { ...block, _key: block._key ?? 'test' }, state)
  const excluded = [...state.excluded.values()]
  const reasons = {}
  for (const x of excluded) reasons[x.reason] = (reasons[x.reason] ?? 0) + 1
  return {
    site: site.id, lang: site.lang, matched: r.matched + excluded.length, listed: r.items.length, overLimit: r.overLimit, excluded: reasons,
    sample: r.items.slice(0, 5).map((i) => ({ id: i.id, title: i.title, url: i.pageUrl })), ...(r.error ? { error: r.error } : {}),
  }
}
