# SEO (built-in plugin)

Meta fields, site defaults for titles and sharing, Yoast-style content analysis, search and social previews, sitemap and robots settings, JSON-LD and SEO audits for agents. The plugin ships with Separe and is on for every project by default. It is written with the public plugin API only, so it is also a reference example for plugin authors.

It pairs with the built-in GEO plugin (`plugins/geo`): GEO owns `llms.txt`, Markdown pages, AI crawler robots rules and Article / FAQ / HowTo / author JSON-LD; SEO owns the site identity (WebSite and Organization or Person markup, the Article publisher) and composes with GEO instead of repeating it.

- Guide: [docs/guides/seo.md](../../docs/guides/seo.md)
- Plugin API: [docs/extending/plugins.md](../../docs/extending/plugins.md)
- Core changes it would like: [CORE-NEEDS.md](CORE-NEEDS.md)

## What it adds

| Area | What |
|---|---|
| Applies to | One list of the document types every SEO feature covers: public types with a URL by default, switched in **Settings › Modules & plugins › SEO › Configure › Content types** (grouped like Content) or `seo_configure`; `options.seo` on a type decides in code (locked in the Studio); private types never |
| Schema types | `seo` (meta title and description, focus keyphrase and synonyms, canonical, noindex, nofollow, leave out of the sitemap, advanced robots, social title, description and images, X card, JSON-LD; the texts are per language in field-level types, the flags shared), `seoJsonLd` (presets: WebPage, Product, ProductGroup with variants and ratings, LocalBusiness, Event, BreadcrumbList, NewsArticle, LiveBlogPosting, JobPosting, RealEstateListing, RealEstateAgent, Custom; the form shows the chosen preset's fields; the vertical presets read the document's own fields and the analysis reports what Google requires and recommends, expired job postings and invalid variants or ratings; paywalled articles get isAccessibleForFree and the paywalled section; Article and FAQ come from GEO, and a NewsArticle or LiveBlogPosting replaces the Article), and `seoSite` with `seoSiteType` and `seoSitePage` (site defaults: identity, title template and separator, description, share image, X handle, robots defaults, per-type defaults, app routes such as `/contact`), which the project adds to its own site settings singleton |
| Validators | `seo.metaTitle` (pixel width), `seo.metaDescription` (characters), `seo.canonical`, `seo.jsonLd`, `seo.titleTemplate`, `seo.shareImage` (1200 × 630), `seo.logo` (112 px), `seo.xHandle`, `seo.score` (whole-document score below a threshold) |
| Metadata | One cascade for every route kind (documents, the homepage, archives, app routes, language roots) with the source of every value: the page, the per-type and site defaults, built-in defaults. WebSite and Organization/Person JSON-LD with `@id`s on the homepage. A document an AI agent wrote or changed (its `_ai` stamp) gets schema.org's `digitalSourceType` on its creative works (`TrainedAlgorithmicMediaDigitalSource` or `CompositeWithTrainedAlgorithmicMediaDigitalSource`; [AI disclosure](../../docs/guides/ai-disclosure.md#structured-data)) |
| Sitemap | SEO › Sitemap settings applied to the core `sitemap.xml` and its JSON form: only the types SEO applies to, per-type priority, change frequency and exclusion (`options.seo.sitemap` in code wins), noindex and "leave out" documents, canonical-elsewhere pages, `lastmod` from `_updatedAt`, image entries, page size of the sitemap index, per-site sitemaps, and per-site sitemap settings over the project's (`sites[].sitemap`, key by key) |
| Routes | `/plugins/seo/:pid/meta`, `site`, `robots`, `robots.txt`, `news-sitemap.xml`, `news-sitemap` (public for published content of public datasets); `analyze`, `context`, `keyphrases`, `audit`, `sitemap/check`, `settings/check`, `types` (`content:read`); `configure` (`admin`) |
| MCP tools | `seo_audit` (one document with its suggested fixes, or the whole site), `seo_meta`, `seo_sitemap_check`, `seo_settings_check` (read-only), `seo_configure` (admin: which types get SEO; other options are settings pages, `update_plugin_settings`) |
| Studio | An **SEO analysis** tab next to the form (scores, checks with fixes, Google desktop and mobile preview, Facebook/LinkedIn and X cards) with the SEO score on the tab, an input for the `seo` field that shows what each empty field inherits, and an **SEO** tool page (site audit, site defaults with a checklist and homepage previews, content types, sitemap preview and settings, robots.txt), all on the types SEO applies to |
| Next.js | [`next.js`](next.js), shipped as `separe/next/seo`: `createSeo(client)` → `siteMetadata()` for the root layout, `metadata()` for `generateMetadata` (documents, the homepage, archives, app routes), `jsonLd()`, `robots()` for `app/robots.ts` (GEO's AI crawler rules included on the server), `sitemap()` and `sitemapPages()` for `app/sitemap.ts`, `newsSitemap()` for the Google News sitemap |

## Use it

Add the fields the Sanity way: `seo` to the document types that have pages, `seoSite` to your site settings singleton (one per site with `singleton: 'perSite'`):

```ts
defineField({ name: 'seo', type: 'seo', group: 'seo' })        // post, page, …
defineField({ name: 'seo', type: 'seoSite', group: 'seo' })    // siteSettings
```

Open a document and choose the **SEO analysis** tab; fill in the site defaults under **Content › Site settings › SEO** and check them in **SEO › Audit › Site defaults**. **SEO** is one sidebar entry (Insights) whose tabs are Audit (this plugin), Search insights, AI visibility and Share images: the other plugins declare `parent: 'seo/seo'` on their tools. Technical and admin-only settings (content types, verification codes, sitemap, robots, analysis limits) are under **Settings › Modules & plugins › SEO › Configure** (per project and per site); a server gives every project its defaults in `separe.config.*`:

```js
// separe.config.mjs: every project's defaults (a project changes them in its own settings)
export default { plugins: [{ use: 'builtin:seo', options: { robots: { disallow: ['/search'] }, sitemap: { images: true } } }] }
```

Server admin › Plugins turns it off for the whole server (no routes, tools, hooks or field types in any project); `{ use: 'builtin:seo', enabled: false }` loads it but leaves it off until a project turns it on.

## Package layout

```
plugins/seo/
  manifest.json     the marketplace listing: identity, author, license, keywords, icon, compatibility, extension
                    points, what it provides and the options schema (index.js reads it)
  icon.svg          the plugin's icon (a search glass with rising bars)
  package.json      npm metadata, mirrors the manifest ("separe": { "manifest": "./manifest.json" })
  index.js          the plugin definition (a plain object; no separe import)
  server/           schema types, validators, routes, MCP tools, data access
  studio/           the Studio module (index.js, seo.css) and lib/: analysis, metadata and sitemap rules
                    shared by the server, the Studio, the Next helper and the tests
  next.js           Next.js helpers (+ next.d.ts)
  CORE-NEEDS.md     extension points this plugin works around
```

## Manifest

`manifest.json` uses the same format as the GEO plugin, so a catalog can index plugins without running their code:

| Key | Meaning |
|---|---|
| `manifestVersion` | Version of this manifest format (`1`) |
| `name`, `title`, `description`, `version` | Identity (`name` is the plugin name; routes mount at `/plugins/<name>/`) |
| `author`, `license`, `keywords` | Listing; `package.json` mirrors `version`, `license` and `keywords` |
| `icon`, `category` | The plugin's own SVG icon (`./icon.svg`, [Icons](../../docs/reference/plugin-catalog.md#icons)) and a catalog category |
| `builtin`, `defaultEnabled` | Ships with Separe; on for projects unless turned off |
| `compatibility` | `separe` and `node` semver ranges, `pluginApi` (the `apiVersion`) |
| `extensionPoints` | Server keys and `studio.*` slots the plugin uses (this one adds `sitemap`) |
| `provides` | Schema types, validators, routes, MCP tools, Studio panels, views, badges and tools, the Next helper |
| `options` | The options schema (Separe fields), the same array the server validates against |

`test/plugin-seo.test.ts` checks that the manifest, `package.json` and the plugin agree.

## Tests

`node --test test/plugin-seo.test.ts`: analysis rules (English and Slovak), title templates, site defaults and the settings lookup, the cascade per route kind and language (homepage, root, archive, app route, multisite), metadata and JSON-LD escaping, sitemap rules and the core endpoints (exclusion, noindex, paging, hreflang, images, private types), robots, option validation, routes and MCP tools including permission denial, a private settings type, cache refresh after editing the settings, the Next helpers, and the built-in registry.

## License

AGPL-3.0-only, like the Separe server ([LICENSING.md](../../LICENSING.md)); the Next.js helpers (`separe/next/seo`) are MIT. The analysis engine is our own; it does not include Yoast SEO code (GPL-3).
