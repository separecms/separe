// SEO: a built-in Separe plugin (src/plugins/builtin.ts) and a reference plugin for the marketplace.
// Plain-object definition: no `separe` import, so it loads from any folder. Identity, options and the listing data
// live in manifest.json (the marketplace reads it without running code); this file adds the code.
//
// Three parts, each with its own switch (seo.search, seo.ai, seo.images); what they share is up here.
//   search   server/   the SEO field, analysis and score, page metadata, sitemap rules, the site audit
//   ai       ai/       llms.txt and Markdown pages, AI crawler rules and hits, answer markup, citation readiness
//   images   cards/    generated share cards (og:image), drawn with Satori (package.json, imported on the first render)
//   shared   server/robots.js: one robots.txt from the rules of search and ai
//            server/share.js: the picture a network gets for a page, for every screen that shows it
//
// Studio modules are in studio/ (SEO), studio/ai and studio/cards, with the pure code the Studio shares in their lib
// folders; the Next.js helpers are ./next.js. Docs: README.md, docs/guides/{seo,geo,share-images}.md.
import { readFileSync } from 'node:fs'
import { checkOptions, structuredDataIssues } from './studio/lib/settings.js'
import { appliesToIssues, cardApplies, checkSeoTypeOption } from './studio/lib/applies.js'
import { schemaTypes } from './server/schema.js'
import { validators } from './server/validators.js'
import { routes as searchRoutes } from './server/routes.js'
import { routes as robotsRoutes } from './server/robots.js'
import { routes as shareRoutes } from './server/share.js'
import { mcpTools as searchTools } from './server/tools.js'
import { dashboardWidgets as searchWidgets } from './server/widgets.js'
import { sitemapHook } from './server/service.js'
import { LINK_JOB, LINK_JOB_DEF, runLinkJob } from './server/links.js'
import { schemaTypes as answerTypes, validators as answerValidators } from './ai/schema.js'
import { routes as aiRoutes } from './ai/routes.js'
import { tools as aiTools } from './ai/tools.js'
import { dashboardWidgets as aiWidgets } from './ai/widgets.js'
import { cardOptionIssues, checkTypeOption } from './cards/config.js'
import { routes as cardRoutes } from './cards/routes.js'
import { mcpTools as cardTools } from './cards/tools.js'
import { warm } from './cards/redraw.js'

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

export default {
  apiVersion: manifest.compatibility.pluginApi,
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  options: manifest.options,
  /** options.seo and options.og on document types: checked when the schema is saved or deployed. */
  typeOptions: { seo: checkSeoTypeOption, og: checkTypeOption },
  /** 0.121: types newly listed in appliesTo and cardTypes are checked on every write path (unknown, private, decided by
   *  the schema). TES-558: so are the paywalled-section class and the news types (never a private type). */
  checkOptions: (e) => [...appliesToIssues(e), ...cardApplies.appliesToIssues(e), ...structuredDataIssues(e), ...cardOptionIssues(e)],
  parts: {
    search: { schemaTypes, validators, routes: searchRoutes, mcpTools: searchTools, dashboardWidgets: searchWidgets },
    ai: { schemaTypes: answerTypes, validators: answerValidators, routes: aiRoutes, mcpTools: aiTools, dashboardWidgets: aiWidgets },
    images: { routes: cardRoutes, mcpTools: cardTools },
  },
  routes: (router, api) => { robotsRoutes(router, api); shareRoutes(router, api) },
  sitemap: (e) => (e.ctx.parts.search ? sitemapHook(e) : undefined),
  hooks: {
    /** Render the cards of newly published documents, so the first share does not wait for a render. */
    async onPublish({ ctx, documents }) { if (ctx.parts.images) await warm(ctx, documents) },
  },
  /** TES-563: the daily check of links to other websites, where the project turned it on. */
  jobs: { [LINK_JOB]: { ...LINK_JOB_DEF, run: runLinkJob } },
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  /** Agent skills (plugin API 2): served at /v1/skills and as MCP resources where the plugin is on. */
  skills: new URL('./skills/', import.meta.url),
  /** Core does not validate instance options from separe.config.*: report problems at start-up. */
  setup({ log, instanceOptions }) {
    for (const i of checkOptions(instanceOptions)) log.warn(`instance option ${i.path}: ${i.message}`)
  },
}
