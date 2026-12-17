---
name: geo
description: Make a site visible and citable in AI answers with the built-in GEO plugin (llms.txt and llms-full.txt you can edit, Markdown twins of pages, AI-crawler robots rules, FAQ and how-to JSON-LD, citation readiness audits). Use when a person asks to be cited by ChatGPT, Claude or Perplexity, to set up or edit llms.txt, to check what the website serves, or to decide which AI crawlers may read the site.
metadata:
  plugin: geo
  audience: server
---

# Make a site citable with the GEO plugin

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

The GEO plugin is built in and on by default. Load its tools with `…/mcp?toolsets=core,geo` or call them by name. Most are read-only (`content:read`); `geo_llms_txt_update` needs `admin`. Make content changes with the core edit tools (dry run first). Other plugin options: `update_plugin_settings { plugin: "geo", section }` (`admin`, validated; `get_plugin_settings` lists the pages). Both [always wait for a person](../../../../docs/reference/permissions.md#always-approval); dry runs run at once. Expected failures are tool errors with a `code` and a `hint`. Guide: [AI visibility (GEO)](../../../../docs/guides/geo.md).

## Make a site citable

1. `geo_llms_txt`: are the right pages listed? `excluded` says why others are not (`no_url`: no permalink or a private type; `noindex`; `excluded`), `issues` what breaks the format. If the summary is missing or the sections are wrong, follow "Edit llms.txt" below.
2. `geo_audit` without `id`: the weakest pages first.
3. Per page, `geo_audit { id }` and fix what fails:
   - **Summary**: 60 words or fewer, the answer first ("Water a cactus every three weeks…", not "In this article…"). `suggestedPatch` has a first draft from the opening text; rewrite it, do not paste it blindly.
   - **Author**: reference an author whose `entity` (type `geoEntity`) has `url` or `sameAs` profiles. With a byline, every author goes in it (role `author`, the lead author first); the check reads the lead author. With the SEO plugin on, a missing author on a type with authors is reported by `seo_audit` (check `author`) and skipped here.
   - **Sources and statistics**: link the source next to every number.
   - **Questions**: phrase H2s as the questions people ask, or add a `geoFaq` field; steps go in `geoHowTo`.
   - **Freshness**: update stale facts; the modified date follows.
4. `geo_robots` with the project's firewall settings: if it reports `firewall_blocks_search`, ask the person to turn off the firewall's `ai-search` preset in the Studio (**Settings › Firewall**; agents cannot change the firewall) and keep `ai-training`; `firewallPresets` lists the presets that match the policy. Ask the person before changing whether training crawlers are allowed; it is a policy choice, not a fix.
5. `geo_llms_txt_check_site`: does the website serve the current `/llms.txt`? `missing` or `differs`: show the Next.js setup from the guide (`app/llms.txt/route.ts` with `export const GET = geo.llmsTxt`); `stale`: the website's cache, it refreshes within `revalidate`.
6. Later, `geo_crawler_hits` shows which AI bots read the site.

`geo_page { id | path, format: "markdown" | "jsonld" }` shows what a page looks like to an answer engine.

## Edit llms.txt

1. `geo_llms_txt { view: "config" }`: the mode (`generated`, `blocks`, `custom`), the blocks in effect (the default sections when none are configured), the header for the site and language, `canEdit`.
2. Build the change. The header: `header: { site?, lang?, title?, summary?, notes? }` (the summary is one or two sentences: what the site is, for whom; ask the person, do not invent it). With the SEO plugin on, an empty title and summary use the SEO site name and description (else the tagline): when those are right, leave the header empty instead of copying them (`view: "config"` shows them as `header.defaultTitle` and `header.defaultSummary`). Sections and text: `options: { llmsMode: "blocks", blocks: [...] }` with block types `geoSection` (`title`, `types`, `filter`, `order`, `limit`, `descriptions`, `optional`, `full`), `geoLinks` (`title`, `items: [{ title, url, description }]`, absolute URLs), `geoText` (`markdown`), `geoCitation` (`name`, `source`), `geoUsage` (`license`, `copyright`), `geoOrganization` (`legalName`, `address`, `ids`, `contacts`, `websites`, `social`; empty fields come from the SEO site identity), `geoContact`, `geoMeta`. Pins and llms.txt titles per page: `options.entries: [{ id, pin?, title?, description? }]`. A whole hand-written file: `llmsMode: "custom"` plus `custom: { markdown }` with placeholders `{{header}}`, `{{sections}}`, `{{section:<key>}}`, `{{block:<key>}}`.
3. Test a new generated section with `geo_llms_txt { view: "section", section }` (a filter error comes back with a hint).
4. `geo_llms_txt_update` with `dryRun: true`: show the person the diff (`diff`, `added`, `removed`) and the `issues`; fix what `configIssues` reports.
5. Run it again without `dryRun` (needs `admin`), with a `note`: it waits for a person's approval in Tasks. A wrong save is undone with `restore` (a history id from `view: "config"`), dry run first.
6. To leave one page out: set `geo.exclude: true` on it with `edit_document` (dry run first), then publish it when you may, else tell the person it waits in the draft.
7. llms-full.txt (off by default): `options: { llmsFull: true, fullMaxKb, fullOptional, fullPreamble }`; `geo_llms_txt { full: true }` lists the pages the size cap leaves out. Turn it on only when the person wants it: most agents prefer llms.txt plus the Markdown pages.

Do not invent facts, statistics or author credentials to pass a check. A missing source is better than a made-up one.
