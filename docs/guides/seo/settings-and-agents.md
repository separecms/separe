---
updated: 2027-01-02
---

# SEO: settings, agents and HTTP routes

The SEO plugin's settings in the Studio and in code, its MCP tools for agents, and its HTTP routes.

The guide, with the site defaults, the `seo` field and the content analysis, is [SEO](../seo.md).

**On this page**

- [Settings](#settings)
- [Agents and MCP tools](#agents-and-mcp-tools)
- [HTTP routes](#http-routes)

## Settings

Plugin options are technical and admin-only. Editorial defaults (site name, title template, description, share image, X handle) are content: see [site defaults](../seo.md#site-defaults-and-the-homepage).

Every SEO setting is set in each project, in **Settings › Modules & plugins › SEO › Configure**. A field you leave alone uses the plugin's default, or the server's when its `separe.config.*` sets one (**Server default, set in code**). **Reset** puts a changed field back to it.

SEO has no server-wide settings in Server admin. To give every project of a server another starting value, set it in the plugin's entry of the server's `separe.config.*` ([Set the options](#set-the-options)).

The **SEO** page has a **Settings** button that opens the project's settings. Each screen starts with a short box: what SEO does, where you see the results, and a **Read the guide** link to this page. Rarely changed options are folded under **Advanced**, which opens by itself when one of them is set. Each option says what it does, why it matters and what the plugin does with the value you pick.

### Project: Content types

![The project's Content types page of SEO: every document type grouped like the Content menu, with a switch per type, a line saying why it is on or off, and private types locked off](../../images/plugin-settings/seo-project-content.webp)

Which document types get SEO: the SEO tab and score, the SEO field, the AI readiness panel, the site audit and the sitemap.

- Types with a URL are on by default. Types without a URL are off, with a hint to give them one in **Settings › Languages & URLs**.
- Private types show a lock and stay off.
- A type the schema decides shows **Set in code**.
- **Advanced** is only for schemas that name things differently: the **Site settings type**, the **Name of the SEO field**, and the summary, author and publication date fields that the [AI readiness checks](../geo.md#citation-readiness) read. Most projects leave them alone.

More: [Which types get SEO](../seo.md#which-types-get-seo), [The seo field](../seo.md#the-seo-field) and [Site defaults and the homepage](../seo.md#site-defaults-and-the-homepage).

### Project: Analysis

![The Analysis page of SEO: the readability checks, the focus keyphrase checks and the score below which editors get a warning, with the measured limits folded under Advanced](../../images/plugin-settings/seo-project-analysis.webp)

What the SEO tab checks on every page:

- **Readability checks** (on or off).
- **Focus keyphrase checks** (on).
- **Warn below this score** (50 of 100). Pages under it get a warning when they are saved and in the site audit. 0 turns the warning off.

The measured limits are under **Advanced**. They follow Google's current limits, so most sites keep them. Change one when this site differs, for example a portfolio of short pages that needs a lower **Minimum words on a page**.

- **Longest search title** (580 px), **Shortest meta description** (120 characters) and **Longest meta description** (156 characters). Titles are measured in pixels, because a W takes more room than an i.
- **Minimum words on a page** (300).
- **Outbound links must be nofollow** (off).

What each check does with these values: [Content analysis](../seo.md#content-analysis).

### Project: Sitemap and robots.txt

This website's sitemap and robots.txt rules:

- **Sitemap**: image entries, the page size, and the change frequency and priority of each type SEO applies to that has a URL. The list also says which types are left out, and why. The switch for that is in **Settings › Languages & URLs** ([Leave a type out of the sitemap](../seo.md#leave-a-type-out-of-the-sitemap)).
- **robots.txt**: paths crawlers must skip, extra rules, and **Block all crawlers** for staging sites.

The **Sitemap** and **Robots** views of the SEO page show the result. In a project with [several sites](../multisite.md), **Per website** holds each site's own values: its `sitemap` values win key by key ([Sitemap settings per site](sitemaps.md#sitemap-settings-per-site)), and its `robots` values add to these or replace them ([The options](#the-options)). Details: [Sitemap](sitemaps.md#sitemap) and [robots.txt](sitemaps.md#robotstxt).

### Project: Structured data

Two settings for news sites:

- **Google News**: the news types and the publication name of the [Google News sitemap](sitemaps.md#google-news-sitemap). Per website in a project with several sites.
- **Paywalled content**: the class of the [paywalled section](structured-data.md#paywalled-content).

Which schema.org type a page emits is set on the page, in **SEO › Structured data** ([Structured data](structured-data.md#structured-data-json-ld)).

### Project: Site verification

Codes from Google Search Console, Bing Webmaster Tools, Yandex, Pinterest and Facebook. Your website prints them as meta tags, so these services can confirm you own the domain. Only admins can set them: [Verification codes](#verification-codes).

### Project: AI crawlers

The page of the AI visibility part: which AI crawlers may visit, whether visits are counted, and the Markdown pages ([AI visibility: Settings](../geo.md#project-ai-crawlers)).

### Edited in their own tools

**llms.txt**, **llms-full.txt**, and **Templates and Brand** of the share images are links above the form. They open the tab of the SEO page where you edit them next to a preview.

### Levels and code

Options are set at three levels:

- **Server default**: the plugin's entry in `separe.config.*`, for every project.
- **Project**: **Settings › Modules & plugins › SEO › Configure** (Content types, Analysis, Sitemap and robots.txt, Structured data, Site verification, AI crawlers), or the API.
- **Site**: the `sites` option, in projects with [sites](../multisite.md).

Project values win over the server default. A site's non-empty values win for that site. `sitemap`, `robots`, `news` and `verification` take per-site values ([per-site options](../../reference/plugin-api/options-and-hooks.md#per-site-options)), and the server checks the site ids.

### Set the options

Every project's default, in the server's config:

```js
// separe.config.mjs: the server's defaults for every project
export default { plugins: [{ use: 'builtin:seo', options: { robots: { disallow: ['/search'] } } }] }
```

Per project (admin), one settings page at a time. Only the keys you send change; `null` puts one back to the server's value or the default. The pages are `content` (Applies to, and the field names), `analysis`, `crawling` (sitemap and robots.txt), `structured` (Google News and paywalled content), `verification` and `crawlers` (AI crawlers and Markdown pages). The parts with their own tools have `llms`, `full`, `templates` and `brand`:

```bash
curl -X PUT "$SEPARE/v1/projects/$PROJECT/plugins/seo/settings/crawling" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{
    "values": { "sitemap": { "types": [{ "type": "post", "priority": 0.8, "changefreq": "weekly" }] } },
    "dryRun": true
  }'
```

Values are validated against the options schema (`422 invalid_options`). An **Applies to** list that turns on a private type, names an unknown type, or contradicts a type's `options.seo` is refused the same way, and so are a private news type and a paywalled section that is not a class selector. Some rules the schema cannot express: the same type twice, an unknown site id, or a removed option still set in `separe.config.*`. These are reported by `GET /plugins/seo/:pid/settings/check` and `seo_settings_check`, and logged at start-up for the config entry.

### The options

- **`settingsType`** (default: auto): `{ type, field }`, the singleton and `seoSite` field of the site defaults, when more than one singleton has one.
- **`verification`**: `google`, `bing`, `yandex`, `pinterest` and `facebook`, the site verification codes ([below](#verification-codes)).
- **`appliesTo`**: `{ on: [...], off: [...] }`, the types that differ from the default ([Which types get SEO](../seo.md#which-types-get-seo)). `on` lists types without a URL that get SEO anyway; `off` lists types with a URL that get none.
- **`seoField`** (default `seo`): the field name of the `seo` object.
- **`titleWidthPx`, `descriptionMin`, `descriptionMax`, `minWords`** (defaults 580, 120, 156, 300): analysis limits.
- **`readability`** (default `auto`): `off` hides the readability checks.
- **`keyphrase`** (default `true`): focus keyphrase checks.
- **`externalNofollow`** (default `false`): outbound links must be `nofollow`.
- **`externalLinks`** (default `false`): links to other websites are asked once a day whether they still answer ([broken links](links.md#check-links-to-other-websites)).
- **`scoreThreshold`** (default 50): `seo.score` warns below it. 0 turns it off.
- **`sitemap`**: `types[]`, `images`, `pageSize` (100 to 50,000) and `servedFrom` ([Sitemap](sitemaps.md#sitemap)).
- **`robots`**: `disallow`, `rules[]`, `blockAll` and `sitemapUrls` ([robots.txt](sitemaps.md#robotstxt)).
- **`news`**: `{ types, publicationName }`, the [Google News sitemap](sitemaps.md#google-news-sitemap). No types: no news sitemap.
- **`paywallSelector`**: the class selector of the [paywalled section](structured-data.md#paywalled-content), such as `.paywall`. Several: separated by commas.
- **`sites`**: per-site values, `[{ site, sitemap?, robots?, news?, verification? }]`. A site's non-empty news types and publication name win.
  - A site's `sitemap` values win key by key, and its per-type rules merge by type ([Sitemap settings per site](sitemaps.md#sitemap-settings-per-site)).
  - A site's `robots.disallow` and `robots.rules` add to the project's.
  - Its `blockAll` and `sitemapUrls` replace them.
  - An empty verification code uses the project's.

### Verification codes

Google Search Console, Bing Webmaster Tools, Yandex, Pinterest and Facebook verify a domain with a meta tag.

The codes are **admin-only plugin options** on purpose. Whoever can set `google-site-verification` can claim the domain's Search Console property, and content editors must not hold that power.

Set them per project or per site. `GET /plugins/seo/:pid/site` returns them, and `seo.siteMetadata()` renders them.

## Agents and MCP tools

The tools are read-only (`readOnlyHint: true`) and need `content:read`, except `seo_configure`, which needs `admin`. They are listed only where the plugin is enabled, and they work on the [types SEO applies to](../seo.md#which-types-get-seo).

They are not in the core tool set. Load the **`seo` toolset**:

```text
https://cms.example.com/mcp?toolsets=core,seo
```

The `X-MCP-Toolsets: core,seo` header works too. A client that calls tools by name can use them without loading.

Writes go through the core tools, so permissions, validation and history apply. The procedure for agents (audit, apply the suggestions, re-check) is the plugin's skill `seo` (`GET /v1/skills/seo`, MCP resource `separe://skill/seo`).

### The tools

The tools of the other parts are in the same toolset: [AI visibility](../geo.md#the-tools) and [Share images](../../reference/share-images.md#mcp-tools).

- **`seo_audit`**:
  - With `id`: one document (its draft). Score, checks with `fix` and `path`, and `suggestions`: `set` operations that fill empty SEO fields, joined in `apply.set` for `edit_document`. In field-level types they write the `locale` you pass (`seo.metaTitle.de`).
  - Without `id`: every page with a URL. Average score, worst first, and grouped issues: missing or duplicate titles and descriptions, missing alt text, structured data problems (`structured_data`, the [checks of each preset](structured-data.md#structured-data-json-ld)), low scores, noindex pages still linked, canonical mismatches, links that lead nowhere (`broken_links`). `type` and `lang` narrow it; the rows come one page at a time (`page`, `pageSize`, default 20; `total`, `pages`), and `seo_audit { id }` gives a row's suggestions.
  - With `links: true`: the links on a site's published pages that have a problem, with the pages they are on and the redirects that would fix them ([broken links](links.md#agents-and-the-api)).
- **`seo_meta`**: the resolved metadata of any page (`path` or `id`; `/` for the homepage). `explain: true` adds the source of every value.
- **`seo_sitemap_check`**: the sitemap preview of a `site`, one page of its URLs (`page`, `pageSize`, default 20; `total`, `pages`), its warnings, and the sitemap `settings` in effect for it with the keys the site sets itself (`overridden`). `news` is the [Google News sitemap](sitemaps.md#google-news-sitemap) when the site has news types (else `null`): `types`, `publicationName`, `submitUrl`, `total`, the first 20 `urls`, or an `error`.
- **`seo_settings_check`**: takes `{ site, lang }`. It returns where the site defaults live, their resolved values, the homepage's metadata, the project's app routes (`appRoutes`), each `pages[]` entry resolved (`pages`: `route`, `kind`, `url`, `meta` with sources), and issues with fixes. `types[]` is the applies-to list: each document type with `on`, `source` (`private`, `code`, `settings`, `default`) and `reason` (`private_type`, `off_in_code`, `on_in_code`, `turned_off`, `turned_on`, `has_url`, `no_url`).
  - Issues about the list:
    - `applies_to_unknown_type` (warning): `appliesTo` names a type the schema does not have. Remove it with `"types": { "<type>": null }`.
    - `applies_to_private_type` (warning): `appliesTo` names a private type. Private types never get SEO; remove the entry.
    - `applies_to_set_in_code` (info): the type's `options.seo` decides, so the entry has no effect.
    - `seo_field_on_private_type` (warning): a private type has an `seo` field that is never used. Remove the field.
    - `site_type_not_applicable` (info): the site defaults have content type defaults for a type SEO does not apply to.
    - `removed_option` (warning): `types`, `excludeTypes`, `sitemap.includeTypes`, `sitemap.excludeTypes` or `panelTypes` is set. They have no effect: use **Applies to** (`appliesTo`), and `permalinks.<type>.sitemap` for the sitemap.
  - Issues about the [Google News sitemap](sitemaps.md#google-news-sitemap), all warnings:
    - `news_unknown_type`: a news type the schema does not have.
    - `news_type_not_applicable`: a news type SEO does not apply to, so its pages are not listed.
    - `news_type_without_date`: a news type without a published date (`options.dates.published` or a `publishedAt` field).
    - `news_no_publication_name`: no publication name and no site name.
- **`seo_configure`** (admin): `types` switches types on or off for every SEO feature at once (`null` puts one back to its default), `dryRun` previews. It returns the saved `appliesTo` and the new `types[]`. Every other option is a settings page: `update_plugin_settings { plugin: "seo", section }`.

  ```json
  { "name": "seo_configure", "arguments": { "types": { "tag": false, "author": true, "page": null }, "dryRun": true } }
  ```

  Refused with a hint: a private type (`422 seo_private_type`), a type the schema decides (`409 seo_type_locked`), and an unknown type (`404 seo_unknown_type`).

### A typical agent loop

1. `seo_audit` without `id`.
2. For each page, `seo_audit { id }` for its suggestions.
3. `edit_document` with `dryRun: true`, then for real.
4. `seo_audit` to confirm.

For written variants, use `run_agent_action` with action `seo` (titles and descriptions) or `altText`.

### Site defaults for agents

Site defaults are content, so agents change them like an editor:

1. `seo_settings_check { site }` names the settings document (`siteSettings.document`) and its issues. `no_site_settings` carries the schema snippet.
2. Edit the document's `seo` field with the core content tools: dry run, then publish.
3. Check the homepage with `seo_meta { path: "/", explain: true }`.

App routes are entries of `seo.pages` (type `seoSitePage`, each with a `_key`). Set the whole array with `edit_document`, then check one with `seo_meta { path: "/contact", explain: true }`.

"Why is this the title?" is `seo_meta { path, explain: true }`. `sources.title` names the level, the field and a label such as "Site settings › SEO › Title template".

### Plugin options for agents

Plugin options (admin) change with the core `update_plugin_settings`, one settings page at a time, with a dry run. It changes only the keys you send and replaces each one whole. One site's values go in `sites` ([Sitemap settings per site](sitemaps.md#sitemap-settings-per-site)). `get_plugin_settings { plugin: "seo", section }` reads a page first:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo", "section": "verification",
    "values": { "verification": { "google": "abc123" } },
    "dryRun": true, "confirm": true
  }
}
```

Which types get SEO has its own tool, `seo_configure { types }`.

## HTTP routes

All routes are under `/plugins/seo/:pid`. Every route takes `?dataset=` (default: the project's default dataset).

Public routes serve published content of public datasets without a token:

- **`GET /meta`**: the resolved metadata of a page. Query: `?id=` or `?path=`, plus `&lang=&site=&url=&perspective=&explain=1`.
- **`GET /site`**: what a root layout needs: site name, title template, defaults, verification, WebSite and Organization. Query: `?site=&lang=`.
- **`GET /robots`**: robots rules (JSON). Query: `?site=&host=&only=ai`.
- **`GET /robots.txt`**: robots.txt. Query: `?site=&host=&only=ai`.
- **`GET /news-sitemap.xml`**: the [Google News sitemap](sitemaps.md#google-news-sitemap). Query: `?site=&lang=`.
- **`GET /news-sitemap`**: the same as JSON: `types`, `publicationName`, `window`, `limit`, `total` and `urls`.

The routes of the other parts: [AI visibility](../geo.md#http-routes) and [Share images](../../reference/share-images.md#http-routes).

Routes that need `content:read`:

- **`GET /analyze`**: the analysis. Query: `?id=&locale=&site=`.
- **`GET /context`**: what the Studio's SEO analysis tab and the `seo` field need: route, site defaults, the document's focus keyphrase (`keyphrase`), the other documents that have it (`otherKeyphrases`) and asset alt texts. Query: `?id=&locale=&site=`.
- **`GET /share`**: the picture networks get for a page and where it comes from ([reference](../../reference/share-images.md#http-routes)). Query: `?id=&lang=&site=&perspective=`.
- **`GET /keyphrases`**: focus keyphrases in use. Query: `?keyphrase=&id=`: only the documents that have this keyphrase (at most 200), without the document `id`.
- **`GET /audit`**: the site audit. Query: `?type=&site=&lang=&limit=` (`limit` defaults to 200 documents).
- **`GET /links`**: links with a problem. Query: `?site=&code=&page=&pageSize=`. `POST /links/check` (`content:write`) starts the check of other websites ([broken links](links.md#agents-and-the-api)).
- **`GET /sitemap/check`**: sitemap preview and warnings. Query: `?site=&offset=&limit=` (`limit` defaults to 200 URLs, at most 5,000).
- **`GET /settings/check`**: site defaults, effective settings and problems. Query: `?site=&lang=`.
- **`GET /types`**: the applies-to list (`types[]`) and what each reason means (`reasons`).

Options are written through the core settings pages: `PUT /v1/projects/:pid/plugins/seo/settings/:page { values }` (admin).

Errors:

- `404 plugin_disabled`: the plugin, or the part the route belongs to, is off in this project.
- `404 not_found`: no page at the path, or no such document.
- `404 seo_unknown_site`: the hint lists the site ids.
- `400 bad_request`: `/analyze` or `/context` without `?id=`.
- `400 seo_no_dataset`.
- `422 seo_not_applicable`: SEO does not apply to the document's type ([Which types get SEO](../seo.md#which-types-get-seo)). The hint says how to turn it on, or why it cannot be.
- `422 seo_private_type`, `409 seo_type_locked`, `404 seo_unknown_type`: `seo_configure` cannot switch that type.
- `404 seo_news_sitemap_off`: the site lists no news types. The hint names the setting.
- `422 seo_news_no_publication_name`: a listed page's language has no publication name and no site name.
