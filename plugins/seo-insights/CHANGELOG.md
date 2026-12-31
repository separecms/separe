# Changelog: SEO insights

All notable changes to the `seo-insights` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

Until plugins got their own versions, changes shipped with Separe releases without a version bump of the plugin. The entries below summarise that history and name the Separe release of each change.

## [Unreleased]

## [2.22.0] - 2026-12-31

### Changed
- The title that the checks read is the one the SEO plugin gives the page: first the field the type names its documents by.

### Fixed
- **Link suggestions never show words of private fields.** They were computed with the rights of whoever opened them first and shared with everybody, so a word of a private field could appear under "Shared". Pages are now read as a visitor sees them.
- **Totals of a site under a domain property.** With several websites on one domain (`example.com` and `shop.example.com`), the clicks, the daily chart and the top queries of the first one included those of the other. Each site now has its own numbers from the next refresh.
- **Unlinked pages in a second website.** A link such as `/about` was looked up in the first website, so pages of the others were listed as unlinked. The homepages of all languages are left out of the list too.
- **Unlinked pages follow the site picker.** The tab listed the pages of every website while the picker showed the first one, and had no picker before Search Console was connected.
- **Pages in a menu are not unlinked.** With the Menus plugin on, a page that a published menu links to is left out of **Unlinked pages**, and the panel does not warn about it.
- **Sites with more than 20,000 pages.** The pages after that were shown as not published and their search data as "No document". **Unlinked pages** also says when a site has more pages than the check reads.
- **Titles.** Documents are called what the Studio calls them, also when their type is titled by `headline` or a field of its own.
- **One site's data** is no longer deleted when a site whose id starts the same (`shop` and `shop-de`) loses its property.
- The hints for agents say that a person pastes the Google key in the Studio.

## [2.21.0] - 2026-12-23

### Changed
- The digest section is found under **Settings › Notifications › Digests**.

## [2.20.0] - 2026-12-21

### Changed
- **The Search insights page uses the width of the window**, like every tool page in the Studio: its title starts at the same left edge as the built-in tools instead of in a centred column.

## [2.19.0] - 2026-12-19

### Changed
- **Refresh search data** reads in words in automations: a one-line summary in the step palette and the step dialog, and its result on a run's page as *Refreshed at*, *Sites* and *Problem* instead of raw keys.

## [2.18.0] - 2026-12-18

### Added
- **Search insights in digests.** The `search` widget is a digest section: clicks and impressions of the digest's period against the period before, and the top queries. A period Search Console has no days of yet (it reports two or three days late) shows the last 28 days. Empty while Search Console is not connected or not refreshed ([Digests: sections from plugins](../../docs/guides/digests.md#sections-from-plugins)).

## [2.17.0] - 2026-12-17

### Changed
- **The service account key is Studio only.** An instance admin adds it in **Server admin › Plugin settings › SEO insights**. Agents cannot set secret plugin settings ([Agent boundaries](../../docs/reference/permissions.md#agent-boundaries)). The `seo-insights` skill says so.

## [2.16.0] - 2026-12-15

### Changed
- **The Search insights widget uses the Studio's stat tiles.** Clicks and impressions look like the other dashboard figures, and a fall in clicks shows in red.
- **Needs Separe 0.202.0 or later** (the stat tiles come from the Studio of 0.202.0).

## [2.15.1] - 2026-12-14

### Fixed
- The search data's days ("Data up to …", the trend chart and the report window) follow the person's date format, through the Studio's `shortDate`.

## [2.15.0] - 2026-12-13

### Changed
- **One route to the settings.** On Search insights, the settings open from the page header's Settings button only; the status line and the not-connected card no longer repeat the link (the compact card in a document panel keeps its own).

## [2.14.0] - 2026-12-06

### Changed
- The dashboard widget has its own icon, and the link to the tool sits in the card's title row like the other cards' (no link row at the bottom).

## [2.13.0] - 2026-12-04

### Changed
- The **Search insights** dashboard widget declares a width of the 12-column grid (6, half the row) instead of a size, so a project admin can place and resize it in Edit dashboard.
- **Agent hints.** `seo_insights_test_connection` and the `seo-insights` skill name the settings page with `section: "connection"` in `update_plugin_settings` (the core tool's argument).

## [2.12.0] - 2026-12-02

### Changed
- `seo_insights_site` starts with `status` (connected, last refresh, window, properties, problems); `seo_insights_status` is gone.
- `seo_insights_site` (with `sort`) and `seo_insights_opportunities` page with `page` and `pageSize` (default 20) instead of `limit`.
- The skill points to `seo_audit` for on-page fixes (the SEO plugin's one audit tool).

## [2.11.0] - 2026-11-28

### Changed
- **Connect on the settings page.** The hints and the skill name Server admin › Plugin settings › SEO insights for the service account key, and `update_plugin_settings { scope: "instance", page: "connection" }` for agents.

## [2.10.1] - 2026-11-25

### Security
- **Search data is marked untrusted for AI runs.** `seo_insights_document`, `seo_insights_site` and `seo_insights_opportunities` return search queries people typed into Google: an AI run that reads them is tainted, so its calls that send data out or publish wait for a person (Separe 0.93).
- **Only the sync and the connection test call Google.** The other tools read stored data and say `egress: false`, so a run that read untrusted input may still use them.

## [2.10.0] - 2026-11-24

### Changed
- **Off in new projects** (`defaultEnabled: false`), as the guide always said: its search data needs a Search Console connection, so a project admin turns it on in **Settings › Modules & plugins**. A project that saved the switch keeps its choice. A project that never touched it is now off; turn it on again there (or `PUT /v1/projects/:pid/plugins/seo-insights { "enabled": true }`). Its options, connection and synced data are kept. The demo seed turns it on in the Demo site.

## [2.9.0] - 2026-11-23

### Changed
- Texts that name the Studio's server administration say **Server admin** (it was *Admin*), as the Studio does since its top bar was reorganized: for example *Server admin › Modules & plugins* and *Server admin › AI*.

## [2.8.0] - 2026-11-21

### Added
- **Search insights on the project dashboard.** A dashboard widget (`seo-insights.search`, marketing): clicks and impressions of the last 28 days against the 28 before, the top queries and pages and how many pages have opportunities, from the stored Search Console data (it never starts a refresh); it says when Search Console is not connected or not refreshed yet. Settings: the site and the number of rows. Agents read the same with `get_widget_data { widget: "seo-insights.search" }` ([Dashboards](../../docs/guides/dashboards.md)). Needs Separe 0.80 or later: the release raises `compatibility.separe` to `>=0.80.0`.

### Changed
- **The daily refresh is a background job.** Search data is fetched once a day by a durable job of the project (`ctx.jobs.every`), not by an in-memory refresh when someone reads stale data. It survives restarts, and a refresh where every site fails is tried again after 5 minutes, 30 minutes and 2 hours. The first read after connecting starts the job; removing the key ends it. Admins see it in `GET /v1/projects/:pid/plugins/seo-insights/jobs`. Needs Separe 0.76 or later.

## [2.7.1] - 2026-11-20

### Fixed
- The connection hints, the setup steps and the option description name Admin › Modules & plugins › SEO insights › Configure for the service account key; they named an "Admin › Plugin settings" section the Studio no longer has (TES-450).

## [2.7.0] - 2026-11-19

### Changed
- The Search insights page is a tab of the **SEO** page (`parent: 'seo/seo'`, Insights section) (TES-517).
- The Google service account key is an instance-only option (Admin › Modules & plugins › SEO insights › Configure); a project sets its property, its document types and the opportunity limits. The server-wide **Opportunities** page is gone.

## [2.6.0] - 2026-11-19

### Changed
- Reads the default language and the fallback chains from `settings.i18n`; project settings no longer have `defaultLocale` or `fallbacks` (Separe 0.69).

## [2.5.0] - 2026-11-18

### Changed
- **Where the settings are.** The README and the hints name the new place of the plugin's settings in the Studio: **Configure** on its card in Settings › Modules & plugins (and in Admin › Modules & plugins for the server-wide values). The addresses did not change.

## [2.4.1] - 2026-11-17

### Fixed
- **One language rule for SEO titles (TES-426).** The "top query missing from the title" opportunity and the AI title suggestions read the title of the URL's language: its SEO title (with its configured fallbacks), else the page's own title in that language. They no longer borrow another language's SEO title or meta description, like the SEO plugin.

## [2.4.0] - 2026-11-17

### Added
- **The settings explain themselves.** What Search insights shows, where, and a link to the Search Console setup guide.
- Document types are a grouped list with checkboxes; the opportunity thresholds say what they do and in which unit.

### Changed
- **License.** The plugin is now under the GNU AGPL v3 (`AGPL-3.0-only`), like the Separe server. It was MIT. Nothing changes in how it works ([License](../../docs/getting-started/license.md)).

### Fixed
- **The link-suggestion corpus uses far less memory.** A cached corpus keeps each document's 25-term vector instead of its full word counts (3,000 documents of 800 words: 143 MB before, 9 MB now), and the cache holds at most 12,000 documents in all, least recently used out.
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).

## [2.3.0] - 2026-11-17

### Changed
- **Settings screens.** Search Console (the key and property) and Panel and opportunities under Settings › Plugin settings › SEO insights; a server-wide service account and opportunity thresholds in Admin › Plugin settings. Search insights has a **Settings** button, and the setup steps link to the Search Console page.

## [2.2.0] - 2026-11-16

### Changed
- **Search insights sits in the sidebar's SEO & AI section** (`section: 'seo'` on its Studio tool) instead of the Developer group.

## [2.1.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [2.0.0] - 2026-11-15

### Added
- A `manifest.json` with the plugin's listing data and its version (the one version source), and a `CHANGELOG.md`. Admin › Plugins shows the version, the changelog and the manifest's details.
- **Search performance from Google Search Console.** Clicks, impressions, CTR and average position per document and per site, for the last 28 days against the 28 days before, a 13-week trend and the top queries. Connected with a Google service account key (a plugin secret), refreshed once a day and on demand, with a connection test and named errors.
- **Opportunities with a next step:** few clicks for the position, almost on page one, losing clicks, and the top query missing from the SEO title. Title suggestions with the server's AI when it is on.
- **Content insights without Google:** the prominent words of a document, internal link suggestions both ways, how many pages link to it, and pages no other page links to.
- A **Search insights** page (overview, pages, opportunities, unlinked pages), the **SEO insights** document panel, MCP tools (`seo_insights_status`, `seo_insights_document`, `seo_insights_site`, `seo_insights_opportunities`, `seo_insights_links`, `seo_insights_sync`, `seo_insights_test_connection`), the automation step `plugin:seo-insights/sync`, routes and a skill.

### Removed
- **Breaking:** the `seo-insights.length` validator, the `seo_insights_score` tool, the search preview and length meters, and the settings `titleField`, `titleFallback`, `descriptionField`, `descriptionFallback`, `titleMin`, `titleMax`, `descriptionMin` and `descriptionMax`. The built-in SEO plugin does all of it with better rules: use `seo.metaTitle` (pixel width) and `seo.metaDescription` instead of `seo-insights.length`, and `seo_audit` instead of `seo_insights_score`.

## [1.0.0] - 2026-11-06

### Added
- Initial release, an example plugin (Separe 0.2.0): the `seo-insights.length` validator for SEO title and description lengths, an MCP tool that scores a document and a Studio panel with a search preview.
- Its own icon (Separe 0.31.0).
