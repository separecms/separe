# Changelog: SEO

All notable changes to the `seo` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

Until plugins got their own versions, changes shipped with Separe releases without a version bump of the plugin. The entries below summarise that history and name the Separe release of each change.

## [Unreleased]

## [3.35.0] - 2026-12-31

### Changed
- **Page titles use the field the type names its documents by,** as the rest of Separe does: the title field of the editor, else the one `preview.select.title` names, else the first of `title`, `name`, `label`, `heading`, `headline` and `siteName`. An empty one falls back to `title`, `name`, `headline` or `heading`. It counts for `<title>`, share texts, structured data, `llms.txt`, Markdown pages and the analysis. An SEO title (`seo.metaTitle`) still wins.

### Fixed
- **Content types hidden from search engines leave the sitemap.** A type with "Hide this type's pages from search engines" (`types[].noIndex`) or "Hide the archive" (`noIndexArchive`) in the site settings had `noindex` on its pages but stayed in `sitemap.xml` and the news sitemap. The sitemap check names the reason `type_noindex`.
- **llms.txt respects "Hide from search engines".** A page with the switch on (`seo.noIndex`), or of a content type hidden in the site settings, was still listed in `llms.txt` and `llms-full.txt`, and the citation check called it indexable. Both now read the same setting as the page's robots tag, and list the page as left out (`noindex`).
- **"Check my site" names the right cache tag** (`separe:<project>:seo`) and helper (`seo.llmsTxt`) in its advice.
- **Pages of a type with its own title field have a title.** A type that names its documents by a field such as `dish` (`preview.select.title`) had an empty page title, its id in `llms.txt` and an SEO analysis that asked for a title. `llms.txt` and links to mentioned pages read `headline` too.
- **Large sites: the SEO rules apply to the sitemap again.** With more pages than one query takes (64 KB of ids, about 1,600 pages with the usual ids), the sitemap was served without the SEO settings, so hidden pages were listed. The SEO panel's analysis, the site audit and the sitemap check failed with `param_too_large`. The page metadata and the sitemap check are also several times faster on large datasets.

## [3.34.0] - 2026-12-25

### Added
- **Markdown at the page's own URL.** `seo.negotiateMarkdown(request)` (`separe/next/seo`) answers clients that prefer `text/markdown` to HTML, such as coding agents. A page without Markdown answers with its HTML.
- **`<link rel="alternate" type="text/markdown">`** in the metadata of a page that has a Markdown version (`alternates.markdown` in `GET /plugins/seo/:projectId/meta`).

### Changed
- `markdownRewrite` handles `/page.md` addresses only. `Accept: text/markdown` is `seo.negotiateMarkdown`.
- Markdown of a paid article (`isAccessibleForFree` off) has the title, the summary and the byline only.

### Fixed
- Switches and numbers of a document are no body text in its Markdown.
- The Markdown of a translation asked for by its id names the URL of its own language.

### Security
- **Private fields and private authors** stay out of Markdown pages, `llms.txt`, `llms-full.txt`, JSON-LD and page metadata, also when the website reads with a token that sees them.

## [3.33.0] - 2026-12-24

### Added
- **What networks show.** The **Share image** tab shows the page as Facebook, LinkedIn and X show it once the draft is published, and where the picture comes from. **SEO analysis** and an empty **Social image** field show the same picture (`GET /plugins/seo/:projectId/share`).
- **Notes on a card.** The preview, `seo_card_preview` and `/cards/preview?json=1` say what a card leaves out: emoji, letters no font has, a missing title.
- **Warnings about a template.** The Share images page and `seo_card_templates` list styles, fonts and colours of a schema template that are not drawn, and a type whose template does not exist.
- **More scripts.** Greek, Cyrillic, Vietnamese, Hebrew and Thai are drawn without a font of your own. Hebrew and Arabic start at the right.
- `{{theme.onAccent}}` in templates: a text colour people can read on the accent colour. The Split template uses it.
- **Templates of blocks** (`cardTemplates`): logo, texts, author, date, a line and fields of the type, saved in the project. The builder shows the card of a real page while you edit, and moves blocks with the mouse or the keyboard. A private field, or one a page hides, is never drawn.
- **`seo_card_template`** saves, changes and deletes one, with a dry run, a revision and warnings. `seo_card_preview` tries an unsaved `layout`.
- **Cards for pages without a document** (`cardPages`): the list of a type, a page of the app, the start page. Off by default.
- **Own picture** and **Redraw** on the **Share image** tab, and a preview of chat apps.
- **Redraw…** on the Share images page: one page, a type, a website or everything, with the number of pages before you click.
- Share images keep to a role's or token's limit on changes. The **Share image** tab shows a page's own picture as read-only when its SEO field cannot be changed. **Redraw** and `seo_card_regenerate` refuse pages outside the limit (`seo_document_out_of_scope`).

### Changed
- **The Share image tab** shows the whole picture first, with **Open full size** (a large window with the original photo next to it), **Download** and **Copy address**. Next to it: the original photo, the template and where each text comes from. The previews of Facebook and LinkedIn, X and chat apps stand side by side.
- **Satori 0.67.1** draws the cards, two to three times as fast. With Satori installed by hand next to `@separecms/server`, install this version.
- **Crop and hotspot** of an image decide what the card shows of it.
- **Many cards at once.** 64 requests wait for up to 8 seconds, previews go first and projects take turns. A refused request gets `Retry-After`.
- **The cache of cards** drops the least recently used ones, beyond 5,000 per project and 2 GB per server.
- A card without a title shows the site's name, never the document's id.
- **The Share images page** has one list, **Where cards are made**, for types and pages, and one **Save** for everything. It says when somebody else changed the same setting.
- **`seo_card_regenerate`** gives cards a new address and says how many pages change. It takes `site` and `pageKey`; `limit` is gone.
- **`seo_card_preview`** returns the picture as an MCP image; `includeImage: false` leaves it out.
- Shorter descriptions of the MCP tools. The [skill](skills/seo/SKILL.md) has the details.
- **A template chosen for a type wins over the one of its schema** (`typeTemplates` before `options.og.template`). The schema's template is what the type starts with, and **From the schema** goes back to it. A row in `typeTemplates` for such a type had no effect before and counts now: remove it to keep the schema's template.
- `seo_card_templates` names the schema's template of a type in `template.schema`.
- **All templates** says what a click does, and starts a new template for the type.

### Fixed
- **An image that is shared as it is** (a page's own picture, its main image, the picture of the website) goes to networks as a JPEG of 1200 × 630, cut by its crop and focal point. Before, networks got the uploaded file and cut it around the middle. Structured data still names the uploaded image.
- **Share images:** a click in the page picker right after typing could choose another page, because the list changed under the pointer.
- The metadata of a private dataset names no share picture, because a network cannot fetch it. The Studio and `noPicture` in `/meta` say why.
- Unpublishing or changing a document purges its card at a CDN that purges by cache tags.
- Long words break instead of running out of the card, and the logo for dark backgrounds is used where the logo stands on a dark colour.
- The previews of the document tabs follow an edit as soon as it is saved.
- The **Share image** tab says **the default** for a type that uses the project's default template.

## [3.32.0] - 2026-12-23

### Changed
- **Share cards use the project's Brand.** A card without a logo of its own shows the logo of Settings › General › Brand (the one for dark backgrounds on a dark card, else the mark). A logo set under Share images, for all websites or for one, still wins. A website without a name uses the display name of the Brand.
- **Share images:** a file that is private in the media library is never drawn on a share image; the image is made as if the document had none.
- The settings have six pages: Content types, Analysis, Sitemap and robots.txt, Structured data, Site verification, and AI crawlers. llms.txt, llms-full.txt, Templates and Brand are links to the tool that edits them. Rare options are under Advanced.
- The page `content` also holds the fields the AI readiness checks read, and shows while Search or AI visibility is on. The page `crawlers` also holds the Markdown options and the freshness check. The pages `markdown` and `readiness` are gone.
- The AI readiness panel shows on the types SEO applies to.
- Whether the sitemap lists a type is set in Settings › Languages & URLs. The sitemap settings show the result and the reason. One site can still leave a type out for itself.

### Removed
- The option `panelTypes`. A stored value has no effect; `seo_settings_check` reports it.

### Fixed
- **Site name on the Share images page can be edited again.** What you typed was not shown and not saved.
- AI visibility › llms.txt: a stored "several languages in one file" choice stays visible when the project has one language or one site left.
- **Share image** names the fields a card value comes from in words ("Seo › Meta description, or Excerpt"). The expression is on hover.

## [3.31.0] - 2026-12-23

### Added
- **AI visibility and Share images are parts of this plugin** (`seo.ai`, `seo.images`), next to Search (`seo.search`). Each has its own switch. Share images stays off until a project turns it on.
- The Next.js helper has `llmsTxt`, `llmsFullTxt`, `markdown`, `reportHit` and `markdownRewrite`.
- `?only=ai` on the robots routes returns the rules for AI crawlers alone.

### Changed
- **Add field in the type builder has one SEO entry.** It puts the fields on their own SEO tab. The plugin's inner types (structured data, content type defaults, app routes) are not offered, and the site defaults only on a singleton.
- One builder writes robots.txt, with the rules of Search and of the AI crawlers.
- The options of AI visibility and Share images have names of their own where they clashed: `llmsSiteName`, `aiTraining`, `aiSearch`, `cardSiteName`, `cardTypes`.

## [3.30.0] - 2026-12-21

### Changed
- **The SEO page uses the width of the window**, like every tool page in the Studio: its title starts at the same left edge as the built-in tools instead of in a centred column.

## [3.29.0] - 2026-12-17

### Changed
- **`seo_configure` always waits for a person.** An agent's change to the plugin's settings (`update_plugin_settings`) waits too. Dry runs still run at once. The real call waits in the project's Tasks, whatever the agent policy says ([Agent boundaries](../../docs/reference/permissions.md#agent-boundaries)). The `seo` skill says so.

## [3.28.0] - 2026-12-15

### Changed
- **The keyphrase check reads only what changed.** Every analysis and site audit compared the document's focus keyphrase with every other document's, and read all of them each time. The keyphrases are now kept with the reader's view of the content (`ctx.content.memo`), and after a write only the changed documents are read again. Readers with a type scope keep their own list, so they never see keyphrases or titles of documents they cannot read. The list of other keyphrases is in document id order.

## [3.27.3] - 2026-12-09

### Fixed
- **The analysis counts the generated share card.** With the Share images plugin on for a type, the share image check of the editor's SEO panel, `seo_audit` and the site audit name the generated card as the share image, in the same order as `seo_meta`, and no longer suggest copying an image into `seo.ogImage` over it.

## [3.27.2] - 2026-12-08

### Fixed
- The site verification notice names **Settings › Modules & plugins › SEO**, where the codes are set.

## [3.27.1] - 2026-12-08

### Fixed
- The SEO tools no longer read the project digest to build their descriptions: an MCP tool call in a large dataset no longer counts every document first.

## [3.27.0] - 2026-12-07

### Changed
- Source comments and older changelog entries no longer carry notes about who decided what and when. Nothing behaves differently.

## [3.26.0] - 2026-12-06

### Changed
- The page has the same width as the other SEO tabs, so the content does not jump when you switch between them.
- The dashboard widget has its own icon, and the link to the tool sits in the card's title row like the other cards' (no link row at the bottom).

## [3.25.0] - 2026-12-04

### Changed
- **Skill.** The `seo` skill calls `copy_locale_values { id, fromLang, toLang, fields }` (the core tool's argument names).
- The **SEO score** dashboard widget declares a width of the 12-column grid (6, half the row) instead of a size, so a project admin can place and resize it in Edit dashboard.
- **Agent tools.** `seo_audit` takes one `lang`: the language to analyse for one document (`id`), the pages of that language for the site audit. The plugin's hints, the `seo` skill and its examples call `update_plugin_settings { plugin: "seo", section, values }` (the core tool names a settings page `section`).

## [3.24.0] - 2026-12-04

### Changed
- **Skill.** The `seo` skill calls `copy_locale_values { id, fromLang, toLang, fields }` (the core tool's argument names).

## [3.23.0] - 2026-12-04

### Changed
- **Skill.** The `seo` skill calls `copy_locale_values { id, fromLang, toLang, fields }` (the core tool's argument names).

## [3.22.0] - 2026-12-03

### Added
- **News and shop structured data.** Presets `NewsArticle` and `LiveBlogPosting` (replacing the GEO plugin's `Article` on the page, with every author, the type's dates and a live blog's updates) and `ProductGroup` (variants with their own SKU or GTIN and offer, `variesBy`, `productGroupID`). `Product` and `ProductGroup` add the document's rating and reviews.
- **Paywalled content:** `isAccessibleForFree` and a `WebPageElement` per class of the new `paywallSelector` setting (page **Structured data**).
- **Google News sitemap:** `GET /plugins/seo/:pid/news-sitemap.xml` and `…/news-sitemap` (JSON), from the new `news` setting (`types`, `publicationName`, per site), listed in robots.txt, reported by `seo_sitemap_check` and `seo_settings_check`; `seo.newsSitemap()` in `separe/next/seo`.
- **Checks** in `seo_audit` and the SEO tab for each preset, plus `paywall` and `news-sitemap`.

## [3.21.0] - 2026-12-02

### Changed
- **One write path for options.** `seo_configure` switches document types only (`types`, `dryRun`); every other option is a settings page (`update_plugin_settings { plugin: "seo", page }`, `PUT /v1/projects/:pid/plugins/seo/settings/:page`). The `POST /plugins/seo/:pid/configure` route is gone, and the Studio's sitemap settings card saves through the `crawling` page.
- **Applies to on every write path.** A settings page or settings file that turns on a private type, names an unknown type or contradicts a type's `options.seo` is refused with `422 invalid_options` (the plugin's `checkOptions`).
- `seo_audit` without `id` and `seo_sitemap_check` answer one page (`page`, `pageSize`, default 20; `total`, `pages`). The site audit rows leave out the per-document suggestions (`seo_audit { id }` has them).
- **One audit tool.** `seo_audit` audits one document with `id` (score, checks and `suggestions`, joined in `apply.set` for `edit_document`) and every page with a URL without it (`type`, `lang`, `limit`). `seo_audit_site` and `seo_suggest` are gone.

### Fixed
- `seo_settings_check` pointed agents at `update_settings` for plugin options; it names `update_plugin_settings`.

## [3.20.0] - 2026-12-02

### Added
- **Founder.** Site defaults › Organization details has a founder (name, optional URL). It becomes the `founder` of the Organization markup.
- The `WebSite` markup has the site `description`.
- `createSeo(client, { cache })` and a `cache` option per call: `cache: 'force-cache'` reads once at build time with no revalidation interval, for static exports.

### Fixed
- `og:locale` is `language_TERRITORY`. A language without a region gets its main territory (`en` → `en_US`). A language without a clear one (`pt`, `zh`) gets no `og:locale` instead of an invalid `pt`.

## [3.19.0] - 2026-12-01

### Changed
- `separe/next/seo` sends a read again after a dropped connection or a 502, 503 or 504, up to 3 times (the client's `maxRetries`; 0 turns it off).

## [3.18.0] - 2026-12-01

### Added
- **App routes in the sitemap.** The plain paths of `seoSite.pages[]` that no document, archive, root or `pathnames` route owns (`/search`) are listed in every language of the site, under its language root, with `hreflang` alternates. Entries with `noIndex` and routes with parameters are not listed.
- **`lastmod` from the site settings.** A language root without a front page document, and a plain path of `pages[]`, get the site settings document's `_updatedAt` as `lastmod`. Without site defaults they have none.
- **`tagline` on `GET /plugins/seo/:pid/site`**, next to `siteName`.

### Fixed
- **A colon separator attaches to the word before it.** With the separator `:`, titles read "Separe: the headless CMS" and "About: Separe". Every caller shares the rule: `/meta`, the `title.template` of `/site` (`%s: Separe`) and the Studio previews.
- **`seo_sitemap_check` lists what `sitemap.xml` lists.** It includes language roots and app routes, which have no document and no type.

## [3.17.0] - 2026-12-01

### Added
- **Who wrote it.** A new `author` check in the SEO analysis: on a type with authors (a byline, `options.byline` or an author reference), a page that names nobody with the role `author` gets a warning whose fix names the field to fill. The site audit and `seo_audit_site` group these pages as `missing_author`, and `seo_audit` returns the check with the field in `path`. The editor reads the live document with the core's `authorsOf`, the server with `ctx.schema.authorsOf`, so both agree. Types without authors get no check.

## [3.16.0] - 2026-11-30

### Added
- **Corrections in structured data.** For a type with a corrections log (`options.corrections`), the Article carries each item of kind *correction* as a schema.org `CorrectionComment` (`text`, `datePublished`) in `correction`, newest first. When the type keeps no updated date of its own (`options.dates.updated`), `dateModified` is the date of the latest correction or update.
- **Every author of a byline.** The meta route returns `authors: [{ id, name, url? }]` (the byline's people with the role `author`, else the author reference), article pages get `openGraph.authors` (`article:author`), and `toNextMetadata` passes `authors` and `openGraph.authors` to Next. Read through the core's `ctx.schema.authorsOf`.

## [3.15.0] - 2026-11-30

### Changed
- The notes on core needs name the ways agents change SEO options: `update_plugin_settings` and `PUT /v1/projects/:pid/plugins/seo { options }`.

## [3.14.0] - 2026-11-27

### Added
- **Served from** in the sitemap settings (`sitemap.servedFrom`, per site): `website` (default) or `separe`. With `separe`, robots.txt lists Separe's sitemap URL (with `host` when the request passes one) unless `robots.sitemapUrls` is set, and the sitemap index points at Separe. **SEO › Audit › Sitemap** and the settings page have a **Served from** choice.
- `seo_sitemap_check` and `GET /sitemap/check` return `servedFrom` and `submitUrl`, the URL to submit in Search Console; each file has its `servedFrom`.
- `seo.robots({ host })` and `GET /robots?host=`.

### Changed
- `seo.sitemapPages()` reads the core's public file list (`…/sitemap/pages`) and needs no token. `seo.sitemap()` takes Next's `id` and `host`, and returns one file.
- The `pageUrls` of the check are the index's `<loc>`s: on the website, or on Separe when it serves the sitemap.

### Fixed
- The sitemap hook reads each document once per language: `extract()` ran up to four times per document with image entries on.

## [3.13.0] - 2026-11-25

### Added
- **AI provenance in JSON-LD:** a document an AI agent wrote or changed (its `_ai` stamp) gets schema.org's `digitalSourceType` on the page's creative works (`WebPage`, `Article`, `BlogPosting`, `FAQPage`, `HowTo` and the like, the GEO plugin's nodes included): `TrainedAlgorithmicMediaDigitalSource` when an agent created it, `CompositeWithTrainedAlgorithmicMediaDigitalSource` when an agent changed it. A value the Custom preset sets itself is kept.
- **JobPosting preset.** Google job search markup from a posting's fields: title, full description, `datePosted`, `validThrough`, `employmentType`, the site identity as hiring organization, the job location or `TELECOMMUTE` with the applicants' country, `baseSalary`, `identifier` and `directApply`.
- **RealEstateListing preset.** A listing with its offer (price, currency, sale or rent, availability from the status) and the property as `about`: its type, address, coordinates, floor size in m² and rooms. Price on request leaves the price out.
- **RealEstateAgent preset.** An office or agent with name, address, coordinates, telephone, email, area served and price range.
- **Structured data checks.** `seo_audit` and the SEO tab report vertical presets that lack the properties Google requires (a problem) or recommends (an improvement), and expired job postings. Each check names the `seoJsonLd` field to set. `seo_audit_site` groups them under `structured_data`.
- `seoJsonLd` fields for the new presets, and `locality`, `postalCode` and `country` for every preset with an address (LocalBusiness too).

### Changed
- The structured data form shows only the fields of the chosen preset.

## [3.12.0] - 2026-11-23

### Added
- **Sitemap settings per site.** In a project with several sites, a site can change the sitemap settings for itself: the types it lists (both ways), each type's priority and change frequency, the image entries and the URLs per file. Its values win key by key over the project's and per-type rules merge by type; the schema's `options.seo.sitemap` still wins over both. Stored in `sites[].sitemap` (`sitemap` is now a per-site option).
- **SEO › Audit › Sitemap** edits them in a multisite project: **Settings for** picks **All sites (default)** or a site, a site's own values carry a badge with a reset each, and the preview below shows that site. The settings page has them under **Per website**.
- `seo_configure` takes `site`: `settings` then sets that site's own `sitemap`, `robots` or `verification` and keeps the rest of its entry (`null` removes one; `404 seo_unknown_site`). `null` for a project option puts it back to its default.
- `seo_sitemap_check` and `GET /plugins/seo/:pid/sitemap/check` return `settings`: the sitemap settings in effect for the site and `overridden`, the keys it sets itself.

### Fixed
- The sitemap check counts each site's files with that site's page size, and without `?site=` uses the first site's settings, like `sitemap.xml`.

## [3.11.0] - 2026-11-21

### Added
- **SEO score on the project dashboard.** A dashboard widget (`seo.score`, marketing): the average SEO score of the pages SEO covers, how many are good, need work or are poor, the most common issues and the weakest pages, from the site audit with the viewer's read access. Settings: the site and the number of rows. Agents read the same with `get_widget_data { widget: "seo.score" }` ([Dashboards](../../docs/guides/dashboards.md)). Needs Separe 0.80 or later: the release raises `compatibility.separe` to `>=0.80.0`.

## [3.10.0] - 2026-11-20

### Changed
- The robots.txt card and the JSON-LD preset description name the GEO plugin by its Studio name, **AI visibility** (TES-532).

## [3.9.1] - 2026-11-20

### Fixed
- The robots.txt card of the SEO page points to Settings › Modules & plugins › SEO › Configure › Sitemap and robots.txt; it named a "Plugin settings" section the Studio no longer has (TES-450).

## [3.9.0] - 2026-11-20

### Changed
- The Audit tab of the SEO page is headed **SEO audit**. The tab bar above it no longer repeats "SEO" (TES-525).

## [3.8.0] - 2026-11-19

### Added
- Settings › SEO › Sitemap and robots.txt: the sitemap rules use the grouped type list of the former SEO page card (field component `seoSitemap`).

### Changed
- The SEO tool is the one **SEO** sidebar entry (Insights section) and its own tab is **Audit**; Search insights, AI visibility and Share images are tabs of it (TES-517).
- The **Content types** tab and the sitemap settings card left the SEO page: SEO's settings live only in Settings › Modules & plugins › SEO › Configure, and the page links there.
- The server-wide **Analysis** and **Sitemap and robots.txt** pages are gone (Separe 0.70: plugin options are per project); a server gives every project its defaults in the plugin's `separe.config.*` entry.

## [3.7.0] - 2026-11-19

### Changed
- Reads the project's languages, default language and a site's own languages from `settings.i18n` and `sites[].i18n`; project settings no longer have `locales` or `defaultLocale` (Separe 0.69).
- Hints and the skill name the renamed MCP tool `run_agent_action` (it had no verb before).

## [3.6.0] - 2026-11-18

### Changed
- **The analysis shows once in the editor.** The **SEO analysis** tab next to the form, with the score on the tab, is the one place for the scores, the checks and the previews. The **SEO** button in the editor header and its side panel, which showed the same analysis, are gone. Agents are not affected: `seo_audit` returns the same analysis.
- **Hints name the new place of the settings.** Configure on the plugin's card in Settings › Modules & plugins (the settings menu has no entry per plugin any more). The addresses did not change.

## [3.5.0] - 2026-11-17

### Added
- **Mentions count as internal links.** The analysis and the incoming-links index read a mention of another document in rich text (`@` in the Studio) as an internal link to it, next to links to documents.

## [3.4.1] - 2026-11-17

### Fixed
- **The analysis reads what the page renders (TES-497).** A field-level translated text counts in the analysed language only, then its fallbacks and the default language (like `separe::locale()`), so the German analysis no longer checks the English first paragraph or counts English words. Hidden page builder sections, and sections outside their visibility window, no longer count either; the sitemap's images and the internal link index skip them too.

## [3.4.0] - 2026-11-17

### Added
- **The settings explain themselves.** Each screen says what the SEO plugin does and where its results show, and links the guide.
- **Analysis limits with reasons.** Title width, description length, minimum words and the score threshold have sliders with units, the recommended value, "Why it matters" and the message the SEO tab shows with the current value. Grouped into Search result length, Content checks and Score.

### Changed
- **License.** The plugin is now under the GNU AGPL v3 (`AGPL-3.0-only`), like the Separe server. It was MIT. The Next.js helpers (`separe/next/seo`) stay MIT, so a website can have any license ([License](../../docs/getting-started/license.md)).
- Plain labels ("Longest search title", "Shortest meta description"); readability checks are an On/Off choice with descriptions; outbound nofollow, the SEO field name and the site settings type are under Advanced.

### Fixed
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).

## [3.3.0] - 2026-11-17

### Changed
- **Settings screens.** Content types, Analysis, Sitemap and robots.txt, and Site verification under Settings › Plugin settings › SEO; server-wide analysis limits, sitemap and robots.txt in Admin › Plugin settings. The SEO page has a **Settings** button, and hints name the new places.

## [3.2.0] - 2026-11-17

### Changed
- **Types with per-document visibility get SEO.** A type with `perDocumentVisibility` is no longer treated as private: its public documents get the SEO tab, metadata and sitemap entries. Its private documents are never read, so they get none.

## [3.1.0] - 2026-11-17

### Changed
- The website routes (`/meta`, `/site`, `/robots`) use `api.context(c, { permission: 'public' })` instead of a query per request that only checked access. A drafts request by a signed-in caller without `content:read` answers `403 forbidden` (it answered `401`).

## [3.0.0] - 2026-11-16

### Added
- **Applies to: one list of the document types SEO covers.** The **SEO analysis** tab, panel and score, the `seo` field, the site audit, the sitemap, the score validator, the editor routes and the MCP tools all read it. By default, public types with a URL (a permalink for the project or a site) get SEO and the rest do not (the site settings singleton, authors without pages).
  - Switch types in **Settings › Plugins › SEO › Applies to** or the SEO page's new **Content types** tab: each row shows the type's title, its name and why it is on or off.
  - In code, `options.seo` on a type decides (`false`, `true` or `{ sitemap: false | { priority, changefreq } }`), is checked at deploy and shows as **Set in code**.
  - Agents read the list in `seo_settings_check` (`types[]`) and `GET /plugins/seo/:pid/types`, and change it with the new `seo_configure` tool (admin; `types: { tag: false }`, `settings`, `dryRun`) or `POST /plugins/seo/:pid/configure`.
- `seo_settings_check` reports `applies_to_private_type`, `applies_to_unknown_type`, `applies_to_set_in_code`, `seo_field_on_private_type` and `site_type_not_applicable`.

### Changed
- **Breaking:** **private types never get SEO.** The handbook, form submissions and every type with `visibility: 'private'` have no SEO analysis tab or panel, no SEO inputs (the field says why) and no score warning, and are never audited, listed in the sitemap or given metadata (`GET /meta` answers 404 even to a token that may read them). Nothing turns them on; `options.seo` on a private type fails the deploy.
- **Breaking:** the options `types`, `excludeTypes`, `sitemap.includeTypes` and `sitemap.excludeTypes` are replaced by `appliesTo: { on, off }`. Migration: put a left-out type in `appliesTo.off` (or `seo_configure { "types": { "tag": false } }`); to keep SEO for a type but leave its pages out of the sitemap, use `sitemap.types: [{ type, exclude: true }]`. Types with a URL get SEO by default, so `types` lists usually need nothing. `seo_settings_check` reports the old keys as `removed_option`.
- A type SEO does not apply to: its pages and archive leave the sitemap (reason `seo_off`) and the audit, and `seo_audit`, `seo_suggest`, `/analyze`, `/context` and `/audit?type=` answer `422 seo_not_applicable` with a hint. `/meta` still answers for its public pages (with `applies: false`), from the document and the site defaults without its own `seo` fields.
- The SEO page's sitemap settings list only the types SEO applies to, by title with the type name under it; values set in code are locked. The site defaults' content type table shows titles too, and marks entries for types without SEO.
- **The SEO page sits in the sidebar's SEO & AI section** (`section: 'seo'` on its Studio tool), with Search insights, AI visibility and Share images, instead of the Developer group.
- **Content types, the sitemap settings and Settings › Plugins › SEO › Applies to group the types like Content:** the structure's folders, order, titles and icons, a summary per group ("2 of 6 get SEO"), and **Form submissions** collapsed with the lock. Each row shows the structure's title, then the type's title, its name and why it gets SEO or not; the switches, locks and Save work as before. The sitemap settings are a grouped list instead of a table, with the switch, change frequency and priority on each row.

## [2.1.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [2.0.0] - 2026-11-15

### Added
- The type's featured image (`featuredImage` on the document type) is the share image after `seo.ogImage` and before the name heuristics (`mainImage`, `image`, `cover`, `heroImage`), on the website (`/plugins/seo/:pid/meta`, `separe/next/seo`) and in the Studio previews. The `social-image` check says which image a page uses, `explain` labels it `This page › Featured image`, and `seo_suggest` no longer copies a featured image into `seo.ogImage`.
- **The primary category is the page's section** (0.44, TES-424). A type whose categories array has `options: { primary: true }` gets `openGraph.section` (`article:section`, passed on by `toNextMetadata`), `articleSection` on the GEO plugin's Article, and a `BreadcrumbList` of home › category › page when the category has a URL. Before a primary is stored, the first category is used. The meta route returns `section: { id, title, url? }`. [Breadcrumbs and the article section](../../docs/guides/seo.md#breadcrumbs-and-the-article-section).
- `seo_audit_site` and `GET /plugins/seo/:pid/audit` take `lang`: the pages of one language. Each audit result has `lang`, `hasMetaTitle` and `hasMetaDescription`.
- Generated share cards: with the Share images plugin (`og`) on, a page without its own `seo.ogImage` shares its generated card, before the featured image. The card comes with `width`, `height`, `type` (`og:image:type`) and `alt`; `sources.ogImage` names the template.

### Changed
- The full-width view is called **SEO analysis**, and the SEO score moved from the editor header into that tab (`SEO analysis 72`).
- **Breaking:** the texts of the `seo` type are per language in field-level types (Separe 0.44, TES-421): `metaTitle`, `metaDescription`, `focusKeyphrase`, `synonyms`, `canonical`, `ogTitle`, `ogDescription`, and the new `alt` of `ogImage` and `twitterImage`. They are stored as `{ "en": …, "sk": … }`. The flags (`noIndex`, `noFollow`, `excludeFromSitemap`, `robots`), `twitterCard`, the images and `jsonLd` stay shared. Document-level types (one document per language) keep one value each. Migration: a stored one-value text counts as the default language's and is stored per language on the next save. A website that reads `seo.metaTitle` of a field-level type in its own queries reads it with `separe::locale(seo.metaTitle, $lang)`. A migration that converts every document at once is in the SEO guide, under SEO in several languages › Upgrading from shared SEO texts.
- A language without its own SEO text falls back to its own cascade (the document title in that language through the title template, its excerpt), never to another language's meta text, unless the project's fallback chain lists that language.
- The analysis, its score, the previews and the **SEO analysis** tab badge follow the editing language. Check and suggestion paths carry the language (`seo.metaTitle.sk`), and a focus keyphrase competes only with keyphrases in the same language. The `explain` labels name the language: "This page › SEO › Meta description (SK)".
- `/meta`, the Next.js helpers and the sitemap read the texts of each page's language. The sitemap checks the canonical URL per language. The validators check each language.
- `seo_audit`, `seo_suggest` and `/analyze` read `locale` per language, the `seo.score` validator scores the document's language (else the default one), and share image alt texts come from the media library in the page's language.

## [1.0.0] - 2026-11-10

### Added
- Initial release, built in (Separe 0.17.0): the `seo` field type, Yoast-style content analysis with fixes, Google and social previews, the SEO tool page (site audit, sitemap settings, robots.txt), routes `/plugins/seo/:pid/meta`, `robots` and `robots.txt`, read-only MCP tools (`seo_audit`, `seo_audit_site`, `seo_suggest`, `seo_meta`, `seo_sitemap_check`, `seo_settings_check`) and the Next.js helper `createSeo(client)`.
- The `seo` agent skill (Separe 0.18.0).
- Option `excludeTypes`: leave document types out of the SEO panel and the site audit (Separe 0.29.1).
- The SEO score as a badge and an **SEO** tab next to the form; robots.txt includes GEO's AI crawler rules and `/meta` includes GEO's JSON-LD (Separe 0.30.0).
- Site defaults in your own site settings (`seoSite`, `seoSiteType`), one resolver with sources for every page, `GET /plugins/seo/:pid/site` and `seo.siteMetadata()`, verification codes, Studio inherited values (Separe 0.31.0).
- App routes in the site defaults (`seoSite.pages[]`) for pages without a document (Separe 0.34.0).

### Changed
- Runs on plugin API 2 only (Separe 0.18.0).
- `defaultOgImage` is a media library image, and the site options take per-site values (Separe 0.30.0).
- **Breaking:** the options `siteName`, `titleTemplate`, `defaultDescription`, `defaultOgImage` and `twitterSite` moved into `seoSite` in the site settings; needs Separe 0.31.0 or later (Separe 0.31.0).
