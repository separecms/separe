# AI visibility (GEO)

**Get found and cited by AI answer engines.** The website's `llms.txt` and Markdown pages, robots rules that split AI training crawlers from AI search crawlers, FAQ / how-to / author structured data, citation-readiness checks in the editor and for agents, and AI crawler hits.

| | |
|---|---|
| Name | `geo` |
| Version | 1.0.0 |
| Ships | built in (enabled by default in every project; turn it off per project, or for the whole server in Server admin › Plugins) |
| Compatibility | Separe ≥ 0.17, plugin API 2, Node ≥ 24 |
| Extension points | options, schemaTypes, validators, routes, mcpTools, Studio document panel and tool page |
| License | AGPL-3.0-only (the Next.js helpers `separe/next/geo` are MIT) |

Full guide: [docs/guides/geo.md](../../docs/guides/geo.md). This plugin is also the reference for writing plugins: it uses only the public plugin API (no `separe` import, a plain-object definition) and keeps its analysis code in pure modules shared by the server, the Studio and the Next.js helper.

## What it does

| Feature | Where |
|---|---|
| Site `llms.txt` ([llmstxt.org](https://llmstxt.org) v2) and `llms-full.txt`, per site and language: an editor with a live preview (generated, block-based or fully custom; sections, links, text, citation, usage, organization and contact blocks; pins and overrides; history; check what the website serves) | `GET /plugins/geo/:pid/llms.txt`, `/llms-full.txt` |
| Markdown version of every page with a URL (`/blog/hello.md`), with YAML front matter | `GET /plugins/geo/:pid/md?path=` |
| robots rules for AI crawlers: training (GPTBot, ClaudeBot, Google-Extended, CCBot, …), search (OAI-SearchBot, Claude-SearchBot, PerplexityBot, …), assistant fetches (always allowed) | `GET /plugins/geo/:pid/robots` |
| FAQPage, HowTo, Article with author Person JSON-LD; the publisher is the SEO plugin's site identity (`ctx.plugins.call`, `"calls": ["seo"]`) | types `geoFaq`, `geoHowTo`, `geoEntity`; `GET /plugins/geo/:pid/jsonld` |
| Citation readiness: TL;DR, dates, author, sources, statistics, questions, lists, URL, robots and firewall | validator `geo.citationReady`, editor panel **AI readiness**, `GET /plugins/geo/:pid/audit` |
| AI crawler hits per bot, category and day | `GET` / `POST /plugins/geo/:pid/hits`, tool page **AI visibility › Hits** |
| Next.js helpers | `separe/next/geo`: `createGeo`, `geoMarkdownRewrite`, `jsonLdScript` |

Two llms.txt files exist: the **site llms.txt** (this plugin, on the website's domain, about the content) and the **agent guide** (Separe core, at `/llms.txt` on the CMS host, about the API). The plugin never serves the bare `/llms.txt` path on the CMS.

## Install

Nothing to install: the plugin is built in. Its page is the **AI visibility** tab of **SEO** in the sidebar, where llms.txt and llms-full.txt are edited with a preview. The other settings are per project, in Settings › Modules & plugins › *AI visibility* › Configure. Every project's defaults, in the server's config:

```js
// separe.config.mjs
export default { plugins: [{ use: 'builtin:geo', options: { training: 'disallow' } }] }
```

Website (Next.js):

```ts
import { createGeo, geoMarkdownRewrite } from 'separe/next/geo'
export const geo = createGeo({ client, token: process.env.SEPARE_READ_TOKEN })   // multisite: site: (request) => siteId
// app/llms.txt/route.ts: export const GET = geo.llmsTxt
// app/geo-md/route.ts:   export const GET = geo.markdown   (proxy: const md = geoMarkdownRewrite(request); if (md) return NextResponse.rewrite(md))
// app/robots.ts:         rules: [...(await geo.robotsRules()), { userAgent: '*', allow: '/' }]
```

## Options

`llmsTxt` (on), `llmsMode` (`generated`, `blocks`, `custom`), `siteName`, `summary`, `notes`, `blocks` (generated sections, custom links, text, citation policy, usage and license, organization, contact, metadata), `entries` (pin and override per document), `customMarkdown` (fully custom file with placeholders), `variants` (header and custom file per language), `combine` and `languageLabels` (several languages in one file), `llmsFull` (off), `fullMaxKb`, `fullOptional`, `fullPreamble`, `markdown` (on), `markdownFields`, `summaryField`, `authorField`, `authorTypes`, `publishedField`, `freshnessMonths`, `training` (allow), `search` (allow), `sites` (per-site values of `training`, `search`, `siteName`, `summary`, `notes`, `customMarkdown`), `hitsTracking` (on), `panelTypes`. The schema with titles and defaults is in [manifest.json](manifest.json). Edit the llms.txt options in the Studio under **AI visibility › llms.txt** (editor with a live preview, diff before saving, history) rather than in the generic form.

## Manifest (marketplace listing format)

`manifest.json` is the listing a marketplace reads without running code. `index.js` takes its name, version, title, description and options from it, so the two cannot drift; `package.json` mirrors name, version, license, keywords and points to the manifest under `separe.manifest`.

| Key | Meaning |
|---|---|
| `manifestVersion` | Format version (1) |
| `name`, `version`, `title`, `description` | Identity; `name` and `version` must match the plugin definition |
| `author`, `license`, `keywords`, `icon`, `category` | Listing data; `icon` is `./icon.svg`, the plugin's own SVG icon (an answer bubble with a spark; [Icons](../../docs/reference/plugin-catalog.md#icons)) |
| `builtin`, `defaultEnabled` | Ships with the server; enabled for projects by default |
| `compatibility` | `{ separe: <semver range>, pluginApi: 1, node }` |
| `extensionPoints` | Which plugin APIs it uses |
| `provides` | Schema types, validators, routes, MCP tools, Studio slots, Next.js entry |
| `options` | The options schema (Separe fields), rendered as the settings form |

## Files

| Path | What |
|---|---|
| `index.js` | Plugin definition: options from the manifest, schema types, the validator, routes, MCP tools, Studio entry |
| `server/engine.js` | Reads published content through `ctx.content` and builds every output |
| `server/llms.js` | llms.txt and llms-full.txt from the configuration (modes, blocks, overrides, languages) |
| `server/manage.js`, `server/sitecheck.js` | Configuration changes with dry run and history, per-document exclusion, the site check |
| `server/routes.js`, `server/tools.js`, `server/hits.js` | HTTP routes, MCP tools, hit counting |
| `studio/index.js` | Studio panel and tool page (plain ES modules, no build) |
| `studio/llms-*.js`, `studio/ui.js` | The llms.txt and llms-full.txt editors, the serve panel, form helpers |
| `studio/lib/*.js` | Pure modules shared by server and Studio: `llms` (render and check), `llmsconfig` (the configuration model), `diff`, `jsonld`, `readiness`, `policy`, `text` |
| `next.js`, `next.d.ts` | Next.js helpers (`separe/next/geo`) |
| `CORE-NEEDS.md` | Core APIs this plugin had to work around, with proposals |

Tests: `test/plugin-geo.test.ts`, `test/plugin-geo-llms.test.ts`; e2e `e2e/tests/llms-txt-editor.spec.ts`.

## For agents (skill)

Use this when a person asks to make their site visible in AI answers, cited by ChatGPT, Claude or Perplexity, or to set up `llms.txt`.

**Tools** (in the `geo` toolset: `…/mcp?toolsets=core,geo`, or call them by name): read-only with `content:read`: `geo_audit`, `geo_llms_txt` (`view`: the file, its configuration or a section test), `geo_llms_txt_check_site`, `geo_page` (Markdown or JSON-LD), `geo_robots`, `geo_crawler_hits`; the write: `geo_llms_txt_update` (`admin`, `dryRun` returns the diff of the generated file). One document leaves llms.txt with `geo.exclude: true`, set with the core edit tools. Make content changes with the core edit tools (dry run first) and change other plugin options with `update_plugin_settings { plugin: "geo", section }` (`admin`, validated). Expected failures are tool errors (`isError`) with `{ error: { code, message, hint } }`. The same procedure ships as the plugin skill [`skills/geo/SKILL.md`](skills/geo/SKILL.md), served at `/v1/skills/geo`.

**Make a site citable:**

1. `geo_llms_txt`: are the right pages listed? `excluded` says why others are not (`no_url`: no permalink or a private type; `noindex`; `excluded`). Change sections, text blocks or the header with `geo_llms_txt { view: "config" }` and `geo_llms_txt_update` (dry run first), and set the `summary` (one or two sentences: what the site is, for whom).
2. `geo_audit` without `id`: the weakest pages first.
3. Per page, `geo_audit { id }` and fix what fails:
   - **Summary**: 60 words or fewer, the answer first ("Water a cactus every three weeks…", not "In this article…"). `suggestedPatch` has a first draft from the opening text; rewrite it, do not paste it blindly.
   - **Author**: reference an author whose `entity` (type `geoEntity`) has `url` or `sameAs` profiles.
   - **Sources and statistics**: link the source next to every number.
   - **Questions**: phrase H2s as the questions people ask, or add a `geoFaq` field; steps go in `geoHowTo`.
   - **Freshness**: update stale facts; the modified date follows.
4. `geo_robots` with the project's firewall settings (`settings.firewall` from the project): if it reports `firewall_blocks_search`, once the person agrees, turn off the firewall's `ai-search` preset and keep `ai-training` (the returned `firewallPresets` match the policy). Ask the person before changing whether training crawlers are allowed; it is a policy choice, not a fix.
5. `geo_llms_txt_check_site`: if the website does not serve the current `/llms.txt` and `.md` pages yet, show the Next.js setup from the guide.
6. Later, `geo_crawler_hits` shows which AI bots read the site.

Do not invent facts, statistics or author credentials to pass a check. A missing source is better than a made-up one.
