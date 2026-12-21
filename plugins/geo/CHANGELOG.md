# Changelog: GEO

All notable changes to the `geo` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

Until plugins got their own versions, changes shipped with Separe releases without a version bump of the plugin. The entries below summarise that history and name the Separe release of each change.

## [Unreleased]

## [2.18.0] - 2026-12-21

### Changed
- **The AI visibility page uses the width of the window**, like every tool page in the Studio: its title starts at the same left edge as the built-in tools instead of in a centred column.

## [2.17.0] - 2026-12-17

### Changed
- **`geo_llms_txt_update` always waits for a person.** Its dry run still runs at once. The real write waits in the project's Tasks, whatever the agent policy says ([Agent boundaries](../../docs/reference/permissions.md#agent-boundaries)).
- **The `geo` skill asks the person to change the firewall.** When `geo_robots` reports `firewall_blocks_search`, the agent asks the person to turn off the `ai-search` preset in the Studio. Agents cannot change the firewall.

## [2.16.0] - 2026-12-15

### Changed
- **The AI visibility widget uses the Studio's stat tiles.** Crawler visits and citation readiness look like the other dashboard figures.
- **Needs Separe 0.202.0 or later** (the stat tiles come from the Studio of 0.202.0).

## [2.15.0] - 2026-12-10

### Changed
- **A path that is not a document page answers 404 from the route index.** The Markdown and JSON-LD routes look up `?path=` in the core's route index. A path the index resolves to no document, such as the home page, an archive or a redirect, is a 404 at once. It used to read every document of the routed types, once per language, before answering.

## [2.14.1] - 2026-12-08

### Fixed
- The Firewall card names **Settings › Firewall**, where the presets are turned on.

## [2.14.0] - 2026-12-07

### Changed
- **Agent runs.** `geo_audit`, `geo_llms_txt`, `geo_page`, `geo_robots` and `geo_crawler_hits` read stored data only and are marked `egress: false`: an AI run that read untrusted input calls them without waiting for a person. `geo_llms_txt_check_site` (it fetches the website) and `geo_llms_txt_update` (it changes a public file) still wait.

## [2.13.0] - 2026-12-06

### Changed
- The page has the same width as the other SEO tabs, so the content does not jump when you switch between them.
- The dashboard widget has its own icon, and the link to the tool sits in the card's title row like the other cards' (no link row at the bottom).

## [2.12.0] - 2026-12-04

### Changed
- The **AI visibility** dashboard widget declares a width of the 12-column grid (6, half the row) instead of a size, so a project admin can place and resize it in Edit dashboard.
- **Skill.** The `geo` skill calls `update_plugin_settings { plugin: "geo", section, values }` (the core tool names a settings page `section`).

## [2.11.0] - 2026-12-03

### Changed
- **Docs.** The README and CORE-NEEDS name the `geo` toolset (`?toolsets=core,geo`); the request for a toolset per plugin is marked done.

## [2.10.0] - 2026-12-02

### Changed
- `geo_audit` without `id` answers one page of the audited pages, worst first (`page`, `pageSize`, default 20; `total`, `pages`; `routed` counts every page with a URL).
- **Seven MCP tools instead of eleven.** `geo_llms_txt` reads the site llms.txt: `view: "file"` (default) renders it, `view: "config"` returns the configuration and the saved versions, `view: "section"` tests a section. `geo_page` returns a page as Markdown (default) or, with `format: "jsonld"`, its JSON-LD. `geo_llms_txt_preview`, `geo_llms_txt_get_config`, `geo_llms_txt_test_section`, `geo_markdown` and `geo_jsonld` are gone.
- `geo_llms_txt_exclude` is gone: set `geo.exclude: true` with the core edit tools (the Studio keeps its button, `POST /plugins/geo/:pid/llms/exclude`).

### Fixed
- A document without a URL on the requested site, but with one on another, says so: `geo_not_routable` with the hint `pass site=<id>`, instead of advising a permalink pattern.
- Leaving out an unknown document answers with a hint.

## [2.9.0] - 2026-12-02

### Added
- `createGeo({ client, cache })`: a fetch cache mode instead of `revalidate`, such as `'force-cache'` for static exports. AI crawler visits still go uncached.

## [2.8.0] - 2026-12-01

### Changed
- `separe/next/geo` sends a read again after a dropped connection or a 502, 503 or 504, up to 3 times (the client's `maxRetries`; 0 turns it off).

## [2.7.0] - 2026-12-01

### Changed
- **The llms.txt header reads the SEO site defaults.** When the options leave them empty and the SEO plugin is on, the H1 is the SEO site name and the `>` summary is the SEO site description, else its tagline. Then the H1 is the site's name. llms-full.txt, `geo_llms_txt_preview` and the editor's preview use the same header, and the editor's empty **Name (H1)** and **Summary** fields show these values as placeholders (`header.defaultTitle` and `header.defaultSummary` of `geo_llms_txt_get_config`).

### Fixed
- **A site that lists no page gets a useful llms.txt.** When no section lists a page (a homepage without a document, a site of app routes), the file links the homepage in a `## Pages` section after its H1 and summary.

## [2.6.0] - 2026-12-01

### Changed
- **Named author is reported once.** With the SEO plugin on, a missing author on a type with authors is reported by the SEO analysis (its `author` check), and citation readiness skips it with a pointer there instead of warning a second time. The audit's `facts.authorBySeo` says so.

### Fixed
- **A photographer is not an author.** Citation readiness counts a document as having an author only when a person has the role `author`, like the SEO analysis: a byline with only photo or editing credits names no author.

## [2.5.0] - 2026-11-30

### Added
- **Corrections in Markdown pages.** A document with a corrections log (`options.corrections`) ends its Markdown page and its `llms-full.txt` entry with a *Corrections and updates* section, newest first (kind, date, text), instead of the notes mixing into the body.
- **Bylines.** The Article JSON-LD names every author (an array of `Person` when there are several), the `editing` credit as `editor` and the other credits (photos, contributor, a project's own roles) as `contributor`. Markdown pages put the byline under the summary ("By A and B. Photos: C."), and the front matter's `author` names every author. The people come from the core's `ctx.schema.authorsOf`: the type's byline, else the `authorField` option.

### Changed
- `authorTypes` defaults to `author`, `person` and the byline's own `to` types. Citation readiness checks the lead author and reads the type's byline field.

## [2.4.0] - 2026-11-30

### Changed
- The README names one way to set the project options: `PUT /v1/projects/:pid/plugins/geo { options }` (the project PATCH refuses `settings.plugins`).

## [2.3.1] - 2026-11-25

### Fixed
- **The llms.txt site check reads long lines in linear time.** Trailing whitespace is trimmed with `trimEnd()` instead of `/\s+$/`, which took seconds on a fetched file with a long run of spaces inside a line (the file may be up to 9 MB).

## [2.3.0] - 2026-11-21

### Added
- **AI visibility on the project dashboard.** A dashboard widget (`geo.ai-visibility`, marketing): AI crawler visits in the period (by group and crawler) and the citation readiness of the pages, the least ready first, read with the viewer's access. Settings: the period, the site and the number of rows. Agents read the same with `get_widget_data { widget: "geo.ai-visibility" }` ([Dashboards](../../docs/guides/dashboards.md)). Needs Separe 0.80 or later: the release raises `compatibility.separe` to `>=0.80.0`.

## [2.2.0] - 2026-11-20

### Changed
- **The plugin is called "AI visibility" in the Studio** (owner, TES-532): its title in the catalog and on its Settings card, the citation audit tool's title, the hints that point to its settings (**Settings › Modules & plugins › AI visibility › Configure**) and the descriptions of the firewall rules it suggests. GEO stays the technical term in descriptions and docs. **Migration:** nothing to do; the plugin name `geo`, its routes, tools and options are unchanged. Tests or scripts that matched the title "GEO / AI SEO" match "AI visibility".

### Fixed
- `geo_llms_txt_get_config` reports `canEdit` from the caller's permissions: plugin tools that only read now run with read-only access (TES-532), which made it `false` for project admins.

## [2.1.1] - 2026-11-20

### Fixed
- The hints for a document without a public URL (the Markdown and JSON-LD routes, the AI readiness check) name Settings › Languages & URLs, the place where permalinks are set (TES-450).

## [2.1.0] - 2026-11-19

### Changed
- The AI visibility page is a tab of the **SEO** page (`parent: 'seo/seo'`, Insights section) (TES-517).
- llms.txt and llms-full.txt are edited only in AI visibility: their settings pages link there (`tool`), and the editor's Settings button is gone.
- The server-wide **AI crawlers** and **Files** pages are gone (Separe 0.70: plugin options are per project); the `separe.config.*` entry gives every project its defaults.

## [2.0.0] - 2026-11-19

### Changed
- Reads the project's languages from `settings.i18n`; project settings and sites no longer have `locales` or `defaultLocale` (Separe 0.69).
- **Breaking:** `separe/next/geo` no longer exports `AI_BOTS`. Import the catalogue from `separe/ai-bots`.

### Fixed
- A site with its own language list (`sites[].i18n.languages`) gets those languages and its own default language in `llms.txt` and the Markdown pages.

## [1.8.0] - 2026-11-18

### Changed
- **Where the settings are.** The README and the hints name the new place of the plugin's settings in the Studio: **Configure** on its card in Settings › Modules & plugins (and in Admin › Modules & plugins for the server-wide values). The addresses did not change.

## [1.7.0] - 2026-11-17

### Added
- **Mentions in Markdown pages.** A mention of another document in rich text (`@` in the Studio) is written as a link to that page with its current title, in the Markdown twin of a page and in `llms-full.txt`. A mentioned document without a public URL (a private or unrouted one) leaves nothing, so its title never leaves the CMS.

## [1.6.0] - 2026-11-17

### Changed
- **The Next.js helper `separe/next/geo` imports nothing from the plugin.** It is the only part of the plugin under the MIT License; the plugin's other files, including the bot rules and JSON-LD modules it used to share, are AGPL only ([Licensing](../../LICENSING.md#file-headers)). Nothing changes for websites.

## [1.5.0] - 2026-11-17

### Added
- **The settings explain themselves.** What GEO / AI SEO does (llms.txt, Markdown pages, AI crawler rules, readiness checks) and where its results show, with the guide.
- AI training and search crawlers are Allow / Block choices that say what each means; the llms.txt mode is a choice with descriptions; author and panel types are grouped type lists; staleness has a slider in months.

### Changed
- **Forged crawler hits no longer inflate the report.** Anonymous hits (a crawler user agent on `llms.txt` or a Markdown page, or the forwarded `x-geo-user-agent`) count at most 30 a minute per client address and project. Hits sent with a token (the website's read token, `POST /hits`) count in full. Give the website's GEO helper a read token so a busy site counts every visit.
- **License.** The plugin is now under the GNU AGPL v3 (`AGPL-3.0-only`), like the Separe server. It was MIT. The Next.js helpers (`separe/next/geo`) stay MIT, so a website can have any license ([License](../../docs/getting-started/license.md)).
- Rare llms.txt settings (blocks, entry overrides, custom Markdown, languages) and the llms-full.txt details are under Advanced.

### Fixed
- The Markdown, JSON-LD and robots routes answer `304 Not Modified` before they build the answer. The JSON-LD route no longer calls the SEO plugin for a cached answer.
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).

## [1.4.0] - 2026-11-17

### Changed
- **Settings screens.** Each project's GEO settings are grouped on pages under Settings › Plugin settings › GEO / AI SEO: llms.txt, llms-full.txt, Markdown pages, AI readiness and AI crawlers; Admin › Plugin settings has server-wide AI crawler and file defaults. AI visibility has a **Settings** button, and the llms.txt editor's "All options" link is now **Settings** (the llms.txt page).

## [1.3.0] - 2026-11-17

### Changed
- The website routes use `api.context(c, { permission: 'public' })`. A signed-in caller without `content:read` may read a **public** dataset's files like an anonymous one (it answered `403`); private datasets still need `content:read`, and write-only tokens still answer `403`.
- **Check my site** can fetch a local site on a server whose public URL is a loopback address (local development), without `SEPARE_ALLOW_PRIVATE_NETWORK`.

### Fixed
- **A signed-in request to a public route counts once** toward the organization's API requests (it built its context twice).
- Old crawler-hit days are dropped once a day, not on every crawler hit (one store listing less per hit).

## [1.2.0] - 2026-11-16

### Changed
- **AI visibility sits in the sidebar's SEO & AI section** (`section: 'seo'` on its Studio tool) instead of the Developer group.

## [1.1.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [1.0.1] - 2026-11-15

### Fixed
- Markdown pages and `llms-full.txt` leave out a `featuredImage` field, like `mainImage` and `image`.

## [1.0.0] - 2026-11-10

### Added
- Initial release, built in (Separe 0.17.0): the website's `llms.txt` and `llms-full.txt`, Markdown pages, AI crawler robots rules (training vs search), FAQ, how-to and author JSON-LD, citation-readiness checks, AI crawler hits, a Studio panel and the **AI visibility** tool page.
- The `geo` agent skill (Separe 0.18.0).
- `geo_robots` returns the firewall presets that enforce the robots policy (Separe 0.20.0).
- Markdown pages render galleries, code, tables and embeds with the SDK's serializers (Separe 0.30.0).
- An llms.txt editor with a live preview, per-page pins and overrides, **Serve on your site** with **Check my site** (Separe 0.33.0).
- `createGeo({ site })` picks the site per request, for one deployment serving several sites (Separe 0.34.0).

### Changed
- Runs on plugin API 2 only (Separe 0.18.0).
- Uses the firewall's AI bot catalogue and categories (Separe 0.20.0).
- The llms.txt name, summary and notes are the options `siteName`, `summary` and `notes`, with per-site values (Separe 0.30.0).
- **Breaking:** the `organization` option is removed; the Article publisher is the SEO plugin's site identity (Separe 0.31.0).
- **Breaking:** the option `sections` is replaced by `blocks` (Separe 0.33.0).

### Fixed
- Titles and summaries decode HTML entities, and a URL is listed once per file (Separe 0.33.0).
