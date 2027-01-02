// MCP tools: agents audit a document (with suggested patches) or the whole site, preview metadata and check the
// sitemap (read-only, content:read; content writes go through the core edit tools, so permissions and history apply),
// and switch the types SEO applies to (seo_configure, admin); other options are the core settings pages'.
import { analyzeDocument, auditSite, configure, pageMeta, settingsCheck, sitemapCheck } from './service.js'
import { linkReport } from './links.js'
import { LINK_PROBLEMS } from '../studio/lib/links.js'
import { JSONLD_PRESETS } from '../studio/lib/settings.js'

// The plugin may call out (manifest network.outbound: the llms.txt site check and Google Fonts), so its tools count as
// egress unless they say `egress: false`. None of these goes online.
const S = (description, extra = {}) => ({ type: 'string', description, ...extra })
const props = (p, required = []) => ({ type: 'object', properties: p, required, additionalProperties: false })
/** 0.121 (CON-3): one page of a list, { page, pageSize, total, pages }, 20 rows by default. */
const PAGING = { page: { type: 'integer', minimum: 1, description: 'Default 1' }, pageSize: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20' } }
const paged = (list, { page, pageSize }) => {
  const size = Math.min(100, Math.max(1, Number(pageSize) || 20))
  const p = Math.max(1, Number(page) || 1)
  return { items: list.slice((p - 1) * size, p * size), page: p, pageSize: size, total: list.length, pages: Math.max(1, Math.ceil(list.length / size)) }
}
const site = S('Site id for multisite projects (Settings → Websites); default: the first site')
/** Every SEO tool works on the types SEO applies to. */
const APPLIES = 'SEO applies to the document types in seo_settings_check `types[]` (default: public types with a URL; private types never); other types answer seo_not_applicable.'

export function mcpTools(tc) {
  // Not `tc.digest ? … : ''`: reading the digest counts the dataset's documents, on every tool call.
  const types = ' Types: see the schema digest.'
  return [
    {
      name: 'seo_audit',
      egress: false,
      title: 'SEO audit',
      description: `With \`id\`: analyse one document (its draft when there is one) like Yoast: meta title width, description length, focus keyphrase placement and density, links, image alt texts, headings, readability, who wrote it (the \`author\` check's \`path\` names the field to fill) and the structured data of \`seo.jsonLd\` (each \`jsonld\` check names the \`seoJsonLd\` field to set: Google's required properties are problems, recommended ones improvements; expired jobs, invalid ratings, reviews and variant IDs), \`paywall\` (paywalled page, no section class set) and \`news-sitemap\` (news page without a publication date). Returns a 0–100 score, traffic-light checks with \`fix\` hints and field \`path\`s, and \`suggestions\`: set operations that fill empty meta title, description and share image (never overwriting a value); apply them with edit_document (dry run first). For AI-written texts use run_agent_action with action "seo". Without \`id\`: audit every document with a URL (up to 1000): average score, one page of documents worst first (page, pageSize), and grouped issues (missing or duplicate titles and descriptions, missing alt text, missing_author, structured data, low scores, linked noindex pages, canonical mismatches). ${APPLIES}${types}`,
      inputSchema: props({
        id: S('Document id; omit to audit the site'),
        lang: S('One document: the language to analyse (field-level types: paths carry it, seo.metaTitle.sk); default: the document language, else the default one. Site audit: only this language; default: every language, each document once'),
        site,
        type: S('Site audit: only this document type'),
        ...PAGING,
      }),
      permission: 'content:read',
      run: async ({ id, site: s, type, lang, page, pageSize }, ctx) => {
        if (!id) {
          // The site audit: every document (up to 1000) scored, one page of rows worst first; suggestions come with seo_audit { id }.
          const r = await auditSite(ctx, { type, site: s, lang, limit: 1000 })
          const { items, ...pg } = paged(r.results.map(({ suggestions: _s, ...row }) => row), { page, pageSize })
          return { ...r, results: items, ...pg }
        }
        const a = await analyzeDocument(ctx, { id, locale: lang, site: s })
        // `apply`: the suggestions as one edit_document `set`, ready to pass on.
        return a.suggestions.length ? { ...a, apply: { tool: 'edit_document', set: Object.fromEntries(a.suggestions.map((o) => [o.path, o.value])) } } : a
      },
    },
    {
      name: 'seo_links',
      egress: false,
      untrustedOutput: true,
      title: 'Broken links',
      description: 'The links on a site\'s published pages that have a problem, worst first, one row per link with the pages it is on (`pages[].path` is the field): missing_page (no page has this address), unpublished (the linked document is not published), broken (404 or 410), unreachable (no answer twice in a row), redirected and moved (`to` is the new address). Links to other websites are checked once a day, only where the project turned that on (`external.enabled`). To fix: edit the link with edit_document, or for a page that moved pass `redirects` to update_redirects { upsert, dryRun: true }; each entry is a guess from the address, so check it first.',
      inputSchema: props({ site, code: S('Only this problem', { enum: Object.keys(LINK_PROBLEMS) }), ...PAGING }),
      permission: 'content:read',
      run: ({ site: s, code, page, pageSize }, ctx) => linkReport(ctx, { site: s, code, page, pageSize }),
    },
    {
      name: 'seo_meta',
      egress: false,
      title: 'Page metadata',
      description: 'The metadata a website renders for any page (a document, the homepage, an archive such as /blog, an app route such as /contact or a path listed in the site defaults\' `pages[]` such as /search, a language root without a front page): title, description, canonical, robots, Open Graph (with og:locale and alternates), X card, hreflang alternates and JSON-LD (WebSite and Organization on the homepage; the page\'s `seo.jsonLd` presets: ' + JSONLD_PRESETS.join(', ') + '; the generated Article, FAQPage and HowTo of published documents). With `explain: true` every value names its `source` in the cascade: the page\'s own field, the per-type defaults or the site defaults in the site settings (seoSite), or a built-in default; use it to answer "why is this the title?" and to know which document and field to edit. App routes take their `seoSite.pages[]` entry first (`page` names it), then the route name through the title template. A private dataset names no share picture (`noPicture`).',
      inputSchema: props({ id: S('Document id (or pass path)'), path: S('URL path, e.g. /blog/hello or / for the homepage'), lang: S('Language'), site, perspective: S('published (default) or drafts', { enum: ['published', 'drafts'] }), explain: { type: 'boolean', description: 'Add `sources` (level, field and a label per value) and `siteSettings` (the settings document and field)' } }),
      permission: 'content:read',
      run: ({ id, path, lang, site: s, perspective, explain }, ctx) => pageMeta(ctx, { id, path, lang, site: s, perspective, explain }),
    },
    {
      name: 'seo_sitemap_check',
      egress: false,
      title: 'Check the sitemap',
      description: 'Preview and validate a site\'s sitemap with the SEO › Sitemap settings applied: listed URLs (lastmod, priority, changefreq, images, hreflang), excluded documents with the reason (seo_off, type_excluded, noindex, type_noindex: the type is hidden from search engines in the site defaults, excluded, canonical_elsewhere), one page of URLs (page, pageSize, total, pages), `files` (each sitemap file with its URL count and pages), `servedFrom` (website: the website serves /sitemap.xml; separe: Separe serves it, cross-submit) with `submitUrl` (for Search Console), and warnings (noindex pages still linked, canonical URLs that are not in the sitemap, relative canonicals). \`news\`: the Google News sitemap (null without news types): types, publicationName, submitUrl, total, the first 20 urls, or error. Set it with update_plugin_settings { plugin: "seo", section: "structured", values: { news: { types, publicationName } } } (admin). `settings` is what is in effect for the site, `overridden` the keys the site sets itself. Change them with update_plugin_settings { plugin: "seo", section: "crawling", values: { sitemap } } for the project, or values: { sites: [{ site, sitemap, robots }] } for one site (admin).',
      inputSchema: props({ site, ...PAGING }),
      permission: 'content:read',
      run: ({ site: s, page, pageSize }, ctx) => {
        // One page of the listed URLs (page, pageSize, total, pages); the sitemap's own file size is settings.pageSize.
        const size = Math.min(100, Math.max(1, Number(pageSize) || 20))
        const p = Math.max(1, Number(page) || 1)
        const { pageSize: _fileSize, pages: _files, next: _next, index: _index, urls, total, ...r } = sitemapCheck(ctx, { site: s, offset: (p - 1) * size, limit: size })
        return { ...r, urls, page: p, pageSize: size, total, pages: Math.max(1, Math.ceil(total / size)) }
      },
    },
    {
      name: 'seo_settings_check',
      egress: false,
      title: 'Check SEO settings',
      description: 'The SEO settings in effect for a site and language, and their problems. Site defaults (site name, tagline, title template, description, share image, logo, X handle, organization details such as legalName and founder { name, url }, per-type defaults, app routes) live in a `seoSite` field of the project\'s site settings singleton; `siteSettings` says which type, field and document (`document`, `exists`, `hasDraft`), `siteDefaults` the resolved values, `homepage` the homepage\'s metadata with sources, `appRoutes` the project\'s pathnames keys and `pages` each `seoSite.pages[]` entry (pages the app renders without a document, such as /contact or /search: `route`, `kind`, `url` and the resolved `meta` with sources). `issues[]` have `code`, `severity`, `path` and `fix`. \`types[]\` is the applies-to list: each document type with \`on\`, \`source\` (private, code = options.seo in the schema, settings, default) and \`reason\`; change it with seo_configure. Edit the site defaults with the core content tools on the settings document, e.g. set `seo.pages` to `[{ _key, _type: "seoSitePage", route: "/contact", title: { en: "…" } }]` (dry run, then publish); plugin options with update_plugin_settings { plugin: "seo", section } (admin).',
      inputSchema: props({ site, lang: S('Language of the site defaults (localized fields); default: the site\'s default language') }),
      permission: 'content:read',
      run: ({ site: s, lang }, ctx) => settingsCheck(ctx, { site: s, lang }),
    },
    {
      name: 'seo_configure',
      egress: false,
      title: 'Switch SEO per type',
      description: 'Which document types get SEO (admin), for every SEO feature at once: types is { "tag": false, "landing": true, "author": null }, where null goes back to the default (on for public types with a URL). Private types and types whose schema sets options.seo are refused (seo_private_type, seo_type_locked). Returns the saved appliesTo and types[]; dryRun shows them without saving. Other options (sitemap, robots, verification, analysis limits, per site) are settings pages: update_plugin_settings { plugin: "seo", section }.',
      inputSchema: props({
        types: { type: 'object', additionalProperties: { type: ['boolean', 'null'] }, description: 'Type name → true, false or null' },
        dryRun: { type: 'boolean', description: 'Show the result without saving' },
      }, ['types']),
      permission: 'admin',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: (args, ctx) => configure(ctx, args),
    },
  ]
}
