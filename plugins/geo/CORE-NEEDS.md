# GEO plugin: core needs

> **Status after plugin API 2 (0.18, TES-323).** Done: 1 (`ctx.routes`; paths resolve through the route index), 2 (`api.cache`), 3 (`PluginError`: `GeoError` carries its brand; tools return `isError` results), 6 in part (`ctx.project.modules`), 7b (a tool set per plugin, 0.17), 8 (the `geo` skill in `skills/geo`), 9 (validators get `project.locales`), 10 (the runtime reads and checks `manifest.json`), 11 (`ctx.llm`). Done in 0.30 (TES-327): 4 (`toMarkdown` in `separe/portable-text`), 5 (no catalogue copy left), and per-site options (`perSite`) for the site name, summary, notes and crawler policy. Open: the firewall part of 6, and 7.


What the GEO plugin needed from core and could not get from the current plugin API (`apiVersion: 1`), how it works around each gap today, and the smallest additive API that would remove the workaround. None of these is implemented in `src/`; the only core change this plugin made is the built-in registry (`src/plugins/builtin.ts` plus four lines in `PluginRuntime`).

Numbers refer to the gaps in `internal/plugins-audit.md` §3.3 where they match.

## 1. Route index reads: `ctx.routes` (G2)

**Workaround.** URLs come from GROQ: `separe::url(_id, $lang, $site)` inside `ctx.content.query`. Resolving a path (`/blog/hello.md` → document) lists every routed document per site language and compares paths, which is fine for small sites but O(documents × languages), ignores previous paths and redirects, and cannot tell fallback rows from current ones.

**Proposal.** Add to `PluginContext` (routes, tools, hooks with a dataset):

```ts
ctx.routes: {
  resolve(req: { path: string; host?: string; site?: string; lang?: string }, opts?: { perspective?: 'published' | 'drafts' }): RouteResult  // = GET …/routes/:dataset/resolve
  docUrls(id: string, site?: string): { id; groupId; type; site; urls: Record<lang, { url; path; fallback? }> }
  list(opts: { site?; lang?; type?; offset?; limit? }): { items: ListedRoute[]; total; next }
  sitemapEntries(opts: { site? }): SitemapEntry[]
  site(id?: string): { id; name; url; languages; defaultLanguage } | null
}
```

Thin wrappers over `src/i18n/resolver.ts` with the caller's `visibleIndex` applied, so private types and read scopes behave as in the delivery API.

## 2. Cache headers and tags for plugin routes: `api.cache()` (G2, D5)

**Workaround.** The plugin computes its own weak ETag (SHA-1 of the body), answers `304`, and sets a fixed `Cache-Control` (`public, max-age=60, s-maxage=300, stale-while-revalidate=86400` for anonymous reads, `private, no-cache` otherwise) and `Cache-Tag: separe,separe:geo`. It ignores the project's `settings.cache`, and a publish does not purge the website's CDN copy of `llms.txt`.

**Proposal.** `api.cache(c, ctx, { tags?: string[], kind?: 'delivery' })`: sets `Cache-Control` from `settings.cache` (as `publicCacheControl` does for the route resolver), an ETag from the dataset's content version plus the request, the standard `separe`, `separe:<dataset>` and `separe:type:<t>` tags, and returns a `304` response when it matches.

**Status (0.18, 0.20).** Done as `api.cache(c, ctx, { tags })`. Since 0.20 every tag carries the project (security audit 0.18 R-07): the route sends `separe:<projectId>`, `separe:<projectId>:ds:<dataset>`, `separe:<projectId>:plugin:geo` and `separe:<projectId>:geo` (the plugin passes `separe:geo`; the core drops the leading `separe:` and adds the project). `createGeo()` in `next.js` tags its fetches with `separe:<projectId>` and `separe:<projectId>:geo` to match.

## 3. Plugin errors with code and hint: `PluginError` (new)

**Workaround.** Routes return the core envelope themselves (`c.json({ error: { code, message, hint } }, status)`). MCP tools return `{ error: { … } }` as a **successful** result, because any non-`SepareError` thrown from a tool becomes `500 plugin_error` and counts as a plugin failure in its health.

**Proposal.** Export `PluginError(status, code, message, { hint, details })` from `separe/schema` and let the runtime treat it like `SepareError` (passed through in routes, `isError: true` in tools, not recorded as a failure). Codes must start with the plugin name (`geo_…`). The docs-coverage check could then read plugin error codes from manifests.

## 4. Portable Text to Markdown in the SDK (G5)

**Workaround.** `studio/lib/markdown.js` has its own `portableTextToMarkdown` and `documentToMarkdown`.

**Proposal.** `toMarkdown(blocks, { components?, linkUrl? })` in `separe/portable-text` (next to `toHTML` and `toPlainText`), with the plugin's implementation as the starting point. The core Markdown → Portable Text converter used on write would then have a round-trip test.

**Status (0.30, TES-327).** Done as `toMarkdown(blocks, { types, unknownType, linkUrl })`. The server's `blocksToMarkdown` (MCP, AI actions) uses it too, and `test/portable-text-markdown.test.ts` has the round trip through `markdownToBlocks`. `server/markdown.js` keeps only what is GEO's: front matter, FAQ and how-to, and which fields are body text.

## 5. One AI-bot catalogue shared with the firewall (G6): done in 0.20 (TES-331)

The catalogue lives in `sdk/ai-bots.js` with the firewall's categories (`ai-training`, `ai-search`, `ai-data-provider`, …). The firewall derives its `ai-training`, `ai-search` and `ai-assistants` lists from it and has one preset per group; 0.30 (TES-327): the copy in the plugin is gone. `lib/bots.js` imports the catalogue (`separe/ai-bots`), and the Studio module, which may only import relative files, reads the bots of each group from the routes (`robots.groups`, `categoryTitle` in the hits report). The search warning fires only for the `ai-search` preset or rules that block search crawlers, and `geo_robots` returns the matching `firewallPresets`. `ai-crawlers` was removed, not kept as a union.

## 6. Firewall settings and module state in the context (new)

**Workaround.** Firewall settings live in their own table, not in `project.settings`, so the plugin cannot see them. The Studio tool page reads them from `GET /v1/projects/:pid` and checks conflicts in the browser; MCP tools take them as an optional `firewall` input. The plugin cannot tell whether the analytics or firewall module is on.

**Proposal.** `ctx.project.modules: Record<ModuleName, boolean>` and a read-only `ctx.firewall?: { mode, presets, rules }` (present when the firewall module is on and the caller can read it).

## 7. AI crawler hits from analytics (new)

**Workaround.** Crawlers visit the website, not the CMS, so the analytics module never sees them. The plugin counts hits itself in its store from what the website forwards (`x-geo-user-agent`, `POST /hits`).

**Proposal.** When the firewall module is on, include site-layer `log` decisions in the reported counters per rule (verify they are), and give plugins `ctx.analytics?.siteCounters({ ruleIds, days })`. Longer term, an analytics "website events" ingest that plugins can tag would replace the plugin's own store.

## 7b. A toolset per plugin (G4)

**Done.** Each plugin's tools are the toolset named after the plugin (`?toolsets=core,geo`), in the policy group `plugins.tools` for policies. Every MCP tool is in exactly one toolset; `plugins` and `plugins.tools` are not toolset names ([Toolsets](../../docs/reference/mcp-tools.md#toolsets)).

## 8. Plugin skills (G3)

**Workaround.** The agent skill is a section of `README.md`; it is not served at `/v1/skills` or as an MCP resource.

**Proposal.** `definePlugin({ skills: [new URL('./skills/geo/SKILL.md', import.meta.url)] })`, served at `/v1/skills` and as `separe://skill/<name>` only in projects where the plugin is enabled, checked by `test/skills.test.ts` like core skills.

## 9. Project settings in validators (new)

**Workaround.** Validators get `project: { id }` only, so `geo.citationReady` cannot know the project's locales; it guesses them from the document's localized `title`.

**Proposal.** Pass `project: { id, locales, defaultLocale }` to validators.

## 10. Manifest support in the runtime (new)

**Workaround.** `definePlugin` rejects unknown keys, so listing data (author, license, keywords, icon, compatibility) lives in `manifest.json`, and `index.js` copies name, version, title, description and options from it.

**Proposal.** Let the runtime read an optional `manifest` (object or URL) on the plugin, check `compatibility.separe` against the running version at load (a load error otherwise), and show `icon`, `author` and the docs link in Settings › Plugins. The SEO plugin (`plugins/seo`) should use the same manifest shape.

## 11. LLM provider for plugins (optional)

**Workaround.** No `geo_suggest_summary` tool: `geo_audit` returns a first summary draft taken from the opening sentences, and agents write the real one.

**Proposal.** `ctx.llm?.complete({ system, prompt, maxTokens })` using the project's configured provider, with tools that use it marked `openWorldHint: true`.
