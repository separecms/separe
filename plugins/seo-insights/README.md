# SEO insights

How your pages do in Google Search, what to improve first, and which pages should link to each other. SEO insights reads Google Search Console and puts clicks, impressions, CTR, position and the top queries next to every document, with advice and a next step. Its link suggestions work without Google.

It pairs with the built-in [SEO plugin](../seo/README.md), which owns the page itself: meta fields, the analysis and score, previews, sitemap and robots. SEO insights covers what happens after publishing.

- Guide, with the Search Console setup step by step: [docs/guides/seo-insights.md](../../docs/guides/seo-insights.md)
- Research and the decision behind it: `internal/research-seo-insights.md` (the maintainers' notes)
- Changelog: [CHANGELOG.md](CHANGELOG.md)

## What it adds

- **The SEO insights panel** in the editor (SEO group):
  - **Search**: the page's numbers for 28 days against the 28 before, clicks per week, opportunities with a next step, AI title suggestions, top queries;
  - **Links**: prominent words, related pages to link to and from, pages linking here.
- **The Search insights page** (project sidebar): overview, pages, opportunities and unlinked pages.
- **MCP tools** (toolset `seo-insights`): `seo_insights_site` (with the connection status), `seo_insights_document`, `seo_insights_opportunities`, `seo_insights_links`, `seo_insights_sync`, `seo_insights_test_connection`.
- **The skill** `seo-insights`.
- **The automation step** `plugin:seo-insights/sync`, to refresh at a fixed time.
- **Routes** under `/plugins/seo-insights/:pid/` (the guide lists them).

## Turn it on

1. Install it in **Server admin › Modules & plugins** (it ships with Separe), or load `plugins/separe.config.mjs`.
2. An instance admin pastes a Google service account key in **Server admin › Modules & plugins › SEO insights › Configure** (one key for the server, an instance-only option), and each project turns the plugin on in **Settings › Modules & plugins** ([setup](../../docs/guides/seo-insights.md#connect-google-search-console)). The **Search insights** page is a tab of **SEO** in the sidebar.
3. Open **Search insights** and choose **Test connection**.

For a demo without Google, start the server with `SEPARE_SEO_INSIGHTS_MOCK=1` and use the key `mock`.

## Package layout

```
plugins/seo-insights/
  manifest.json     identity, version (the one version source), network hosts, tools, options, the test route
  index.js          the plugin: routes, MCP tools, the automation step
  lib/
    google.js       the Search Console client: the service account key, the RS256 JWT, the token, paging, named errors
    sync.js         the daily sync into the plugin store (ctx.store), the windows, the daily background job (ctx.jobs)
    data.js         the read side: URL → document mapping with the caller's route index, the views, the corpus
    insights.js     the math: windows, changes, the expected CTR by position, opportunities
    content.js      prominent words, links, related documents and link suggestions
    urls.js         URL normal form and Search Console property matching
    mock.js         made-up Search Console answers for tests and demos
    errors.js       errors with a code and a hint
  studio/           the Studio module: index.js, panel.js, page.js, ui.js
  skills/           the agent skill
  changes/          changelog fragments of the next release
```

## How it stores data

No migration: everything is in the plugin's per-project store (`ctx.store`).

- `status`: the last refresh, its window, errors and the property per site.
- `site:<site>`: the site's daily totals, top queries and the current page generation.
- `pages:<site>:<generation>:<n>`: the pages, 13 weekly cells each and the top queries, in chunks below the store's 256 KB limit.

Each refresh writes a new generation, points the site at it, then deletes the old one. Nothing older than 13 weeks is kept.

## Core needs

- **A start without a reader.** The daily refresh is a background job (`ctx.jobs.every`, a day apart, three retries with backoff). A job runs as the caller that scheduled it, so the first read after connecting starts the series. A hook that runs when a plugin is turned on in a project would let it start without one.

## Tests

`node --test test/plugin-seo-insights.test.ts`: URL rules and property matching, the math and opportunities, the windows and chunking, the Google client (JWT signature, token caching, paging, retries, named errors) with fixtures, content insights, and the plugin on a server with the mock transport (sync, the views, scoped access, MCP tools, title suggestions, the automation step, permission denials). No network. `e2e/tests/seo-insights.spec.ts` covers the page and the panel at desktop width and 375 px.

## License

AGPL-3.0-only, like the Separe server ([LICENSING.md](../../LICENSING.md)).
