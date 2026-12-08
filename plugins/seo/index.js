// SEO: a built-in Separe plugin (src/plugins/builtin.ts) and a reference plugin for the marketplace.
// Plain-object definition: no `separe` import, so it loads from any folder. Identity, options and the listing data
// live in manifest.json (the marketplace reads it without running code); this file adds the code.
//
//   applies to     one list of the document types SEO covers (studio/lib/applies.js): private types never, the schema's
//                  options.seo, the appliesTo option, else the types with a URL. Every feature below reads it.
//   type options   options.seo on document types (false | true | { sitemap }), checked at schema deploy
//   schema types   seo (meta, keyphrase, robots, sitemap, social, JSON-LD), seoJsonLd, seoSite (site defaults, TES-354), seoSiteType, seoSitePage (app routes, TES-359)
//   validators     seo.metaTitle, seo.metaDescription, seo.canonical, seo.jsonLd, seo.score
//   sitemap hook   SEO › Sitemap settings on the core sitemap.xml (types, noindex, priority, images, paging)
//   routes         /plugins/seo/:pid/{meta,site,robots,robots.txt,analyze,context,keyphrases,audit,sitemap/check,settings/check,types,configure}
//   MCP tools      seo_audit (a document or the site), seo_meta, seo_sitemap_check, seo_settings_check, seo_configure
//   dashboard      the SEO score widget (TES-518): the site audit's summary on the project dashboard
//   Studio         an "SEO analysis" document view (analysis, search and social previews) and an "SEO" tool page
//   Next.js        ./next.js (generateMetadata, JSON-LD, robots (with GEO's AI rules, composed on the server), sitemap)
//
// Docs: README.md and docs/guides/seo.md. Shared pure code (analysis, metadata, sitemap rules) lives in studio/lib so
// the Studio can load it too. AI crawler rules, llms.txt, and Article / FAQ / HowTo / Person / Organization JSON-LD
// belong to the GEO plugin (plugins/geo); SEO composes with them instead of duplicating them.
import { readFileSync } from 'node:fs'
import { checkOptions, structuredDataIssues } from './studio/lib/settings.js'
import { schemaTypes } from './server/schema.js'
import { validators } from './server/validators.js'
import { routes } from './server/routes.js'
import { mcpTools } from './server/tools.js'
import { dashboardWidgets } from './server/widgets.js'
import { sitemapHook } from './server/service.js'
import { appliesToIssues, checkSeoTypeOption } from './studio/lib/applies.js'

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

export default {
  apiVersion: manifest.compatibility.pluginApi,
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  options: manifest.options,
  /** options.seo on document types (false | true | { sitemap }): checked when the schema is saved or deployed. */
  typeOptions: { seo: checkSeoTypeOption },
  /** 0.121: types newly listed in appliesTo are checked on every write path (unknown, private, decided by the schema).
   *  TES-558: so are the paywalled-section class and the news types (never a private type). */
  checkOptions: (e) => [...appliesToIssues(e), ...structuredDataIssues(e)],
  schemaTypes,
  validators,
  sitemap: sitemapHook,
  routes,
  mcpTools,
  /** TES-518: the SEO score widget of the project dashboard (server/widgets.js; agents read it with get_widget_data). */
  dashboardWidgets,
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  /** Agent skills (plugin API 2): served at /v1/skills and as MCP resources where the plugin is on. */
  skills: new URL('./skills/', import.meta.url),
  /** Plugin-to-plugin calls (TES-327): robots.txt includes the GEO plugin's AI crawler rules through ctx.plugins.call. */
  calls: manifest.calls,
  /** Core does not validate instance options from separe.config.* (CORE-NEEDS N4): report problems at start-up. */
  setup({ log, instanceOptions }) {
    for (const i of checkOptions(instanceOptions)) log.warn(`instance option ${i.path}: ${i.message}`)
  },
}
