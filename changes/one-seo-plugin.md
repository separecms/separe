## One SEO plugin

Summary:
- Breaking: **One SEO plugin.** AI visibility and Share images are parts of the SEO plugin, each with its own switch. Settings, switches and published addresses move with the upgrade; code that imports `separe/next/geo` changes.
- Changed: **One template gallery.** Page templates, dashboards, agents and automations start from the same gallery in the Studio.
- Added: **Parts of a plugin.** A plugin can split what it adds into parts with a switch each, at the server, the organization and the project.

### Upgrade notes
The upgrade moves the settings, switches, crawler hits, llms.txt history and installed fonts of the plugins `geo` and `og` into `seo`. What was on stays on, and what was off stays off. Nothing in your content or schema fields changes: `geoFaq`, `geoHowTo`, `geoEntity`, `geoSettings` and `options.og` keep their names.

**These addresses keep working**, so websites and shared links need no change for them:
- `/plugins/geo/<project>/` with `llms.txt`, `llms-full.txt`, `md`, `jsonld`, `robots` and `hits`;
- `/plugins/og/<project>/card/…` and `/plugins/og/<project>/info`.

**Websites on the `separe` package:**
- Import `createSeo` from `separe/next/seo` instead of `createGeo` from `separe/next/geo`. `llmsTxt`, `llmsFullTxt`, `markdown` and `reportHit` are on it.
- Use `markdownRewrite` instead of `geoMarkdownRewrite`. It rewrites to `/page-md`: rename the folder `app/geo-md` to `app/page-md`, or pass `{ route: '/geo-md' }`.
- Drop `geo.robotsRules()` (`seo.robots()` has the rules) and `geo.jsonLd()` (`seo.meta()` has the markup).

**Switches and settings over the API, MCP and in files:**
- `{ "plugins": { "geo": … } }` is `seo.ai`, and `og` is `seo.images`. `{ "seo": false }` turns off all three; to turn off only the former SEO plugin, use `seo.search`.
- The settings pages are under `/plugins/seo/settings/`. Options with a new name: `training` is `aiTraining`, `search` is `aiSearch`, the `siteName` of llms.txt is `llmsSiteName`, the `siteName` of the cards is `cardSiteName`, and the `appliesTo` of the cards is `cardTypes`.
- Entries `builtin:geo` and `builtin:og` in `separe.config.*` are read as parts of `builtin:seo`, with a warning at start. Move them: `{ use: 'builtin:seo', options: { … }, parts: { ai: true, images: true } }`. An entry `{ use: 'builtin:seo', enabled: false }` now turns off all three parts; for the former meaning write `parts: { search: false }`.
- A settings file with `plugins.geo` or `plugins.og` reports them as not installed. Rename them.

**MCP tools:** the toolsets `geo` and `og` are `seo` (`?toolsets=core,seo`). The tools have new names:

```text
geo_audit                →  seo_ai_audit
geo_llms_txt             →  seo_llms_txt
geo_llms_txt_update      →  seo_llms_txt_update
geo_llms_txt_check_site  →  seo_llms_txt_check
geo_page                 →  seo_ai_page
geo_robots               →  seo_robots
geo_crawler_hits         →  seo_crawler_hits
og_templates             →  seo_card_templates
og_preview               →  seo_card_preview
og_regenerate            →  seo_card_regenerate
og_configure             →  seo_card_types
og_install_font          →  seo_card_font
```

- Policies of tokens, AI agents, agent templates and personas take the new names. An agent that had one of the three toolsets gets no tool it did not have: the others are in its **Never allow** list. Instructions people wrote that name a tool are not changed.
- The skills `geo` and `og` are topics of the skill `seo`.

**Code:**
- Schemas: the validator `geo.citationReady` is `seo.citationReady`. Stored schemas are changed; change your code before the next deploy.
- Structure in code: the tools `geo/geo` and `og/share-images` are `seo/ai` and `seo/share-images`. Dashboards in code: the widget `geo.ai-visibility` is `seo.ai-visibility`.
- Error codes that began with `geo_` or `og_` begin with `seo_`, for example `og_no_card` → `seo_no_card` and `og_busy` → `seo_card_busy`. `geo_bad_request` and `geo_not_found` are `bad_request` and `not_found`.
- The header `x-separe-og` is `x-separe-card`.
- The other routes of `/plugins/geo/` and `/plugins/og/` moved under `/plugins/seo/`: the page audit is `ai/audit`, and the previews, templates and fonts of the cards are under `cards/`.

**Use cases.** `get_project_context`, `list_dashboard_templates` and `GET /v1/dashboards/…/templates` name what a project is for as `useCases` (`{ primary, looksLike, matches }`) instead of `purposes`. A dashboard template has `useCase` instead of the list `purposes`.

**A checkout of the repository** installs the card renderer with `npm --prefix plugins/seo install`.

### Added
- **Parts of a plugin**: `parts` in `manifest.json`, `definePlugin` and a config entry; `ctx.parts`; `part` on settings pages and Studio extensions. The switch is `<plugin>.<part>` ([Parts](docs/reference/plugin-api/options-and-hooks.md#parts)).
- **Part switches in the Studio**: under the plugin's row in **Modules & plugins** at every level, and on the plugin's page.

### Changed
- **One template gallery** in the Studio for pages and databases, dashboards, agents and automations, the organization's own templates included: cards, a search from ten templates, and a page per template with its settings or preview.
- **One list of use cases** (website, workspace, forms and leads, general) for the starter schemas of `separe-server init` and the starting dashboards. A project made with the `blog` starter starts with the Website dashboard.
- **One robots.txt.** `GET /plugins/seo/:pid/robots` writes the rules of Search and of the AI crawlers. `?only=ai` returns the AI crawler groups alone.
- **One Next.js helper.** `separe/next/seo` has the metadata, robots, sitemap, `llms.txt` and Markdown page handlers.
- **`get_plugin` is shorter**: without `detail` it lists the option names, not their whole definitions.
- Projects exported from an older server take the same new settings when they are imported.
