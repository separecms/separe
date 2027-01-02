---
name: seo
description: Audit and improve a page's or a whole site's SEO with the built-in SEO plugin (meta title and description, focus keyphrase, alt text, canonical, robots, sitemap, JSON-LD presets such as NewsArticle, ProductGroup, JobPosting and RealEstateListing, the Google News sitemap), set up the site defaults (site name, title template, homepage description, share image, organization), make a site citable in AI answers (llms.txt, Markdown pages, AI crawler rules) and generate branded share images. Use when a person asks why a page does not rank or why it has a certain title, to fill missing meta fields, to check the sitemap or robots.txt, to be cited by ChatGPT, Claude or Perplexity, or why a shared link shows the wrong image.
metadata:
  plugin: seo
  audience: server
---

# Improve SEO with the SEO plugin

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

The SEO plugin is built in and on by default. Its tools for search are read-only (`content:read`), except `seo_configure` (admin); you change documents with the core edit tools (dry run first), so validation and history apply. Load them with `…/mcp?toolsets=core,seo` or call them by name. Guide: [SEO](../../../../docs/guides/seo.md).

## Quick Reference

The plugin has three parts, each with its own switch in **Settings › Modules & plugins** (`seo.search`, `seo.ai`, `seo.images`). The tools of a part that is off are not listed. This page is about Search; load the topic you need:

- [references/ai-visibility.md](references/ai-visibility.md): llms.txt, Markdown pages, AI crawler rules, citation readiness, crawler hits
- [references/share-images.md](references/share-images.md): generated share images: types, templates, colours, fonts, previews

## Which types get SEO

`seo_settings_check` returns `types[]`: every document type with `on`, `source` and `reason`. Every SEO feature and tool follows this one list; a document of another type answers `seo_not_applicable`.

- `private_type`: private types (the handbook, every form) never get SEO. Nothing turns it on. Do not suggest it.
- `on_in_code`, `off_in_code`: the schema's `options.seo` decides. Changing it is a schema change for the person who owns the code.
- `has_url`, `no_url`: the default, on for types with a URL.
- `turned_on`, `turned_off`: an admin's choice. Change it with `seo_configure { types: { "tag": false } }` (`true` on, `false` off, `null` back to the default), dry run first; the real call waits for a person's approval in Tasks. Ask before switching a type off: its pages leave the sitemap and the audit.

Every value in a page's `<head>` comes from one cascade: the page's own `seo` field and fields → the per-type defaults → the site defaults (a `seoSite` field in the project's site settings singleton, one document per site) → built-in defaults. `seo_meta { path, explain: true }` names the source of each value.

## Set up the site defaults and the homepage

1. `seo_settings_check { site }`: where the site defaults live (`siteSettings.type`, `field`, `document`, `exists`), the resolved values, the homepage's metadata, and `issues[]` with a `fix` each.
2. `no_site_settings`: the schema has no singleton with a `seoSite` field. Add `defineField({ name: 'seo', type: 'seoSite', group: 'seo' })` to the site settings singleton (or create one: `singleton: 'perSite'`, see the `fix`) in the project's schema code and deploy it, or ask the person who owns the schema. `ambiguous_site_settings`: an admin pins it with the `settingsType` option.
3. `no_settings_document`: create it with `create_document` (`site` for a per-site singleton), then fill `seo`: `siteName` (or leave it to the document's own `siteName`), `tagline`, `description` (120–156 characters, what the site offers), `image` (1200 × 630), `logo` (square, at least 112 px), `xHandle`, and per type in `types[]` (`archiveTitle`, `titleTemplate`, `noIndex` for tag or thank-you pages). Dry run, then publish. Text fields are localized: fill each language.
4. The homepage title is the front page's own `seo.metaTitle`, else "site name – tagline": there is no homepage title in the site settings. Set the front page's meta title only when the person wants something else.
5. Check with `seo_meta { path: "/", site, explain: true }` (and each language root, e.g. `/sk`), then `seo_settings_check` again.
6. Pages the app renders without a document (`/contact`, `/search`, a thank-you page): add entries to `seo.pages` (type `seoSitePage`, each with a `_key`): `route` (a `pathnames` key from `seo_settings_check.appRoutes`, or a path without the language prefix), `title` (used as written; empty: the route name through the template), `description`, `noIndex` (also leaves the sitemap). `seo_settings_check.pages` shows each entry resolved; `page_route_not_app` means a document owns that URL, so edit the document instead. Check with `seo_meta { path: "/contact", explain: true }`.
7. Verification codes (Google Search Console, Bing, …) are admin-only plugin options: `update_plugin_settings { plugin: "seo", section: "verification", values: { verification: { google: "…" } }, dryRun: true }`. Never put them in content.

## Several languages

- In a field-level type (one document, values per language) the `seo` texts are per language: `metaTitle`, `metaDescription`, `focusKeyphrase`, `synonyms`, `canonical`, `ogTitle`, `ogDescription` and the alt of `ogImage`/`twitterImage`. Write them as `seo.metaTitle.sk`. The flags (`noIndex`, `noFollow`, `excludeFromSitemap`, `robots`) are shared: `seo.noIndex`.
- In a document-level type (`_lang` on the document) each translation holds one value: `seo.metaTitle`.
- Pass `lang` to `seo_audit`, with or without `id`, for each language the site serves. Suggestions then write that language only.
- A language without its own text falls back to its own cascade (the title in that language through the template), never to another language's meta text. Translate the texts instead: `copy_locale_values { id, fromLang, toLang, fields: ["seo"] }` copies them as a starting point, then rewrite them in the target language.

## Why does a page have this title or description?

`seo_meta { path, explain: true }`: `sources.title` (and `description`, `ogImage`, `robots`, …) has `level` (`document`, `type`, `page`, `site`, `settings`, `builtin`), `field` and a `label` such as "Site settings › SEO › Title template". Edit that document and field: the page for one page, `seoSite.types[]` for every page of a type, `seoSite.pages[]` for an app route, `seoSite` for the whole site.

## One page

1. `seo_audit { id, lang }`: a 0–100 score, traffic-light checks with a `fix` hint and the field `path`, and `suggestions`: deterministic set operations for empty fields (meta title from the title and the template, description from the excerpt, share image from the main image), joined in `apply.set` for `edit_document`.
2. The suggestions never overwrite a value, and it never copies the type's featured image into `seo.ogImage`: the featured image is the share image already.
   - The share image is `seo.ogImage` → the generated card when Share images is on for the type (`sources.ogImage.level: "plugin"`; [share images](references/share-images.md)) → the type's featured image (`featuredImage` on the type; `get_schema` shows `[featured image: <field>]`) → an image named `mainImage`, `image`, `cover` or `heroImage` → the type's and the site's share image. The `social-image` check says which one a page uses.
   - A page without a share image: set its featured image. Change the schema only when the type has no featured image yet (the user's call).
   - Breadcrumbs and the article section come from the primary category (`primaryCategory` when the categories array has `options: { primary: true }`; the first category before one is set). To change them, set the primary category with `edit_document`, never a text field.
3. Apply the fixes with `edit_document` (dry run first). Write a real description when the suggestion is a cut excerpt: 120–155 characters, the page's promise first. An empty meta title is fine when the template gives a good title.
4. Images without alt text: write it yourself, or use `run_agent_action` with action `altText`.
   - An `author` check that warns: the page names nobody with the role author. Its `path` is the byline (or author) field. Ask the user who wrote it and add that person with `edit_document`; never guess a name.
5. Run `seo_audit { id }` again and report the new score.

## Structured data (JSON-LD presets)

A page's `seo.jsonLd` is an array of `seoJsonLd` items, each `{ _key, _type: "seoJsonLd", preset, …fields }`. Presets: `WebPage`, `Product`, `ProductGroup`, `LocalBusiness`, `Event`, `BreadcrumbList`, `NewsArticle`, `LiveBlogPosting`, `JobPosting`, `RealEstateListing`, `RealEstateAgent`, `Custom` (`json`). Article, FAQPage and HowTo come from AI visibility (fields `geoFaq` and `geoHowTo`), WebSite and Organization from the site settings: never add them as `Custom`.

- **Pick the preset by the page.** A job posting: `JobPosting`. A property for sale or rent: `RealEstateListing`. A real estate office or agent: `RealEstateAgent`. Another shop or office: `LocalBusiness`. A news story: `NewsArticle`. Live coverage of an event: `LiveBlogPosting`. A product sold in sizes or colors: `ProductGroup`; one without variants: `Product`.
- **Articles.** `NewsArticle` and `LiveBlogPosting` replace the generated Article on the page and keep its authors. Their dates come from the type's `options.dates`; the authors from the byline. A live blog reads its updates from the document's `liveUpdates` array (`time`, `headline`, `text`); `coverageStartTime` is the item's or the document's.
- **Paywalled pages.** A page is paywalled only when its `isAccessibleForFree` field is `false`; never set that field on your own. Without a paywalled-section class the audit's `paywall` check says so: an admin sets it with `update_plugin_settings { plugin: "seo", section: "structured", values: { paywallSelector: ".paywall" } }`, the class the website wraps the paywalled part in.
- **Products.** Each variant needs its own `sku` or `gtin`; `productGroupID` is required. Ratings and reviews come only from the document (`aggregateRating`, `reviews`): never invent a rating or a review to fill a gap.
- **Leave the item's fields empty when the document has the value.** The vertical presets read the document's own fields: `datePosted`, `validThrough`, `employmentType`, `remote`, `locality`, `country`, `salaryMin`, `salaryMax`, `salaryCurrency`, `salaryUnit`, `externalId` for jobs; `price`, `currency`, `priceOnRequest`, `offer`, `status`, `propertyType`, `areaM2`, `rooms`, `address`, `location`, `reference` for listings; `address`, `phone`, `email`, `location` for offices. Copying them into the item makes them go stale.
- **Fill a gap on the item** only when the document has no such field, e.g. `organization` for a job at another company, `country` for a remote job, `numberOfBedrooms` for a listing. Field names: `get_schema` on `seoJsonLd`; titles name the presets each field is for.
- **The checks.** `seo_audit` has `jsonld` checks: `missing` lists the properties, `path` the item's field (`seo.jsonLd[0].datePosted`), `fix` where the value can come from. A problem is a property Google requires; an improvement one it recommends.
- **An expired job posting** (`validThrough` passed) is a problem. Do not move the date to silence it: ask whether the job is still open, else unpublish the posting.
- Check the result with `seo_meta { id }` (`jsonLd`).

## The whole site

1. `seo_audit { lang }` (no `id`): the average score, the worst pages first, and grouped issues (missing or duplicate titles and descriptions, `missing_author`: pages of types with authors that name none, `structured_data`: invalid or incomplete JSON-LD and expired job postings, noindex pages that are still linked).
2. Fix the worst pages one by one with the steps above. Ask before changing many documents at once.
3. `seo_audit { links: true, site }`: links that lead nowhere or redirect, with the page and the field of each. Edit the link in the document. For a page that moved, check the guess in `suggestion`, then pass `redirects` to `update_redirects { upsert, dryRun: true }` and show the result before you write.
4. `seo_sitemap_check { site }`: listed URLs and excluded documents with the reason (`seo_off`: SEO does not apply to the type; `type_excluded`; `noindex`; `type_noindex`: `types[].noIndex` or `noIndexArchive` in the site defaults; `excluded`; `canonical_elsewhere`), warnings, and `settings`: the sitemap settings in effect for that site, with `overridden` naming what the site sets itself. `servedFrom` says who serves sitemap.xml (`website` or `separe`) and `submitUrl` is the URL to submit in Search Console. In a project with several sites, check each site. `news` is the Google News sitemap when the site has news types: its `submitUrl`, `total` and recent `urls`; a news page without a published date gets the `news-sitemap` check in `seo_audit { id }`.
5. `seo_settings_check`: the site defaults and plugin settings, and problems the forms cannot catch.

## Settings

Plugin options belong to a project admin, and every change [always waits for a person](../../../../docs/reference/permissions.md#always-approval) in Tasks (dry runs run at once). Which types get SEO: `seo_configure { types, dryRun }`. Everything else (verification codes, sitemap and robots rules, analysis limits) is a settings page: `get_plugin_settings { plugin: "seo", section }` to read it, `update_plugin_settings { plugin: "seo", section, values, dryRun }` to change the keys you send (pages `content`, `analysis`, `crawling`, `structured`, `verification`, `crawlers`). Which types the sitemap lists is not a plugin setting: read `get_settings { section: "i18n" }`, add `sitemap: { include: false }` to the type in `permalinks`, and send the whole `permalinks` object back with `update_settings { section: "i18n", dryRun: true }` (it replaces the stored one). `structured` holds the Google News sitemap (`news: { types, publicationName }`) and the paywalled-section class (`paywallSelector`). Site names, titles, descriptions and share images are content in the site settings, not options.

In a project with several sites, one site can have its own sitemap settings: `update_plugin_settings { plugin: "seo", section: "crawling", values: { sites: [{ site, sitemap: { types: [{ type, exclude?, priority?, changefreq? }], images?, pageSize?, servedFrom? }, robots? }] }, dryRun: true }`. A site entry holds the site's `sitemap` and `robots`: send both, or the one left out goes back to the project's. `servedFrom: "separe"` makes Separe serve the sitemap (cross-submit: robots.txt lists Separe's URL); the default `website` expects the website to serve /sitemap.xml (SDK helpers or a rewrite). The site's values win key by key over the project's, per-type rules merge by type, and the schema's `options.seo.sitemap` wins over both. Send only what differs for that site; `sites: [{ site }]` puts the site back on the project's settings. Confirm with `seo_sitemap_check { site }` (`settings.overridden`).

## Rules

- Never invent facts, prices or claims to make a description longer.
- Keep one focus keyphrase per page; `seo_audit` reports keyphrases other pages already use.
- `noindex` is a decision for the person, not a fix.
- Do not repeat the site description as every page's meta description: it is the homepage's.
