# Core needs of the SEO plugin

> **Status after plugin API 2 (0.18, TES-323) and 0.30 (TES-327).** Done: N1 (`ctx.routes`; `server/data.js` no longer keeps `api.unstable_app`), N2 (`api.cache` on `/meta` and `/robots`), N3 (`ctx.configure`), N4 (instance options are checked at load and listed as warnings), N7 (the `seo` skill in `skills/seo`), N5 in 0.30 (`image` and `perSite` options), N10 in 0.30 (`ctx.plugins.call`). N6 in 0.30 (below). Open: N8. N9 is gone with file mode and its local client (removed after 0.85).
>
> **0.31 (TES-354):** N5 shrinks to the admin-only per-site options (`robots`, `verification`): the editorial values (site name, title template, description, share image, X handle) moved into the `seoSite` object of the project's own site settings singleton, so they are localized, versioned and editable by editors. The image option is no longer used by this plugin. N10 now runs both ways: GEO calls SEO's `/site` for the Article publisher (GEO declares `"calls": ["seo"]`), and SEO's `/meta` calls GEO's `/jsonld` with `publisher=none` so the two never call each other in a circle. The inherited-value display of the `seo` field uses `renderDefault({ field: { ...field, _inheritedFields } })` (the Studio's generalized `_inherited`, see the [plugin API](../../docs/reference/plugin-api/studio.md#field-inputs)).
>
> **0.30 (TES-327):** N6 done in the editor: `documentBadges` (the SEO score after the title) and `documentViews` (the full-width **SEO** tab) ([plugin API](../../docs/reference/plugin-api/studio.md#media-library-and-document-points)). The panel stays for the analysis next to the form. Badges in document lists are not built: a list row has no full document to analyse.


The SEO plugin uses only the public plugin API, plus the small core changes listed under "Done". The items under "Wanted" are worked around inside the plugin today; each has the API it would like. Numbers refer to `internal/plugins-audit.md` § 3.3 where they match.

## Done in 0.18 (small, additive)

| Change | Where | Why |
|---|---|---|
| Built-in plugin registry (shared with WS-G, commit `14e10fc`): `BUILTIN_PLUGINS` (this branch adds `seo`), `builtin:<name>` entries | `src/plugins/builtin.ts` (new), four lines in `PluginRuntime` (`loadFromEnv`, `register`) | SEO ships with core and is on by default (owner decision) |
| Plugin `sitemap(event)` extension point | `sdk/schema.js` (`PLUGIN_KEYS`), `sdk/schema.d.ts` (`PluginSitemapEvent`), `PluginRuntime.sitemap()`, `describe().provides.sitemap` | The core `sitemap.xml` / `sitemap` endpoints read SEO › Sitemap settings |
| `sitemapRows()` (entries with `id`, `type`, `lang`), `publicEntry()`, `images` in `SitemapEntry`, `pageSize` in `sitemapXml()`, `?page=` on the JSON sitemap, plugin settings in the sitemap ETag | `src/i18n/resolver.ts`, sitemap part of `src/server/routes/routes.ts` | Image sitemaps, configurable sitemap index, per-document exclusion |
| `RouteService.sitemap(project, ds, access, opts)` | `src/i18n/routeIndex.ts` | The sitemap check needs the same rows as the endpoint |
| A toolset per plugin (audit G4): plugin tools carry `toolset: <plugin>` | `src/mcp/registry.ts` (`Tool.toolset`), `src/mcp/tools/plugins.ts`, `inToolsets` in `src/mcp/server.ts`, `plugin` on `PluginRuntime.tools()` entries | `?toolsets=core,seo` lists the SEO tools without every other plugin's |

## Wanted

### N1. Route index in the plugin context (audit G2)

Today `server/data.js` keeps `api.unstable_app` from `routes()` in a module-level set and calls `app.routes.sitemap()` from tools, because MCP tools get no `api`. Proposal:

```ts
interface PluginContext {
  routes: {
    /** Published sitemap rows of a site as the caller sees them (before plugin hooks). */
    sitemapRows(opts?: { site?: string; origin?: string }): PluginSitemapEntry[]
    /** resolve(path) → { status, id, lang, alternates } like GET /routes/:dataset/resolve */
    resolve(path: string, opts?: { site?: string; lang?: string }): unknown
    /** URLs of a document per language, like GET /routes/:dataset/doc/:id */
    docUrls(id: string, opts?: { site?: string }): { urls: Record<string, { url: string; path: string }> }
  } | null   // null without a dataset
}
```

### N2. Cache helper for website routes (audit G2)

`/meta` and `/robots` set a fixed `Cache-Control` and no ETag. Proposal: `api.cache(c, { tags?: string[] })` returns a `304` response or sets `ETag`, `Cache-Control` from `settings.cache` and `Cache-Tag` (`separe:doc:<id>`, `separe:type:<type>`), like the core resolver's `cache()`.
Status: done in 0.18 as `api.cache(c, ctx, { tags })`. Since 0.20 every tag carries the project (security audit 0.18 R-07): `separe:<projectId>`, the dataset tag, `separe:<projectId>:plugin:seo` and the plugin's `separe:seo` as `separe:<projectId>:seo`.

### N3. Plugins update their own project options

Agents change SEO settings with the core `update_plugin_settings` (the settings pages), and which types get SEO with `seo_configure { types }`. A plugin MCP tool cannot write its own options, so there is no focused `seo_configure_sitemap` tool that merges one key. Proposal: `ctx.configure({ options })` for tools and routes whose permission is `admin`, validated by `PluginRuntime.configure`.

### N4. Validate instance options at load

`separe.config.*` options are merged without validation against the options schema; the plugin re-checks cross-field rules in `setup()` and logs warnings. Proposal: `PluginRuntime.#add` runs `validateOptions(optionFields, r.options)` and records a load warning (not an error) per issue.

### N5. Options that hold an image, and per-site options

Options cannot hold an `image` (so the default share image is a URL) and are per project only (so per-site values live in the `sites[]` option array). Proposal: allow `image` in options (stored as an asset reference, resolved to a URL in `ctx.options`), and a `perSite: true` flag on option fields that the Settings form renders as one tab per site.

**Status (0.30, TES-327).** Done as proposed, the per-site part as a generated `sites` option (`[{ site, <perSite fields> }]`, site ids checked by the server) that the options form renders as a list, not tabs. The plugin's own `sites[]` option, its site-id check and its URL check are gone. **0.31:** the editorial per-site options (and the `defaultOgImage` image option) moved into content (`seoSite`); `robots` and `verification` stay `perSite`.

### N6. Studio: document badges and a document view

The score shows inside the panel only. A `documentBadges: [{ name, component }]` slot (editor header and document lists) and a `documentViews` slot (a full-width "SEO" tab next to the form, like Sanity's `S.view.component`) would let the score sit next to the title and give previews more room.

### N7. Plugin skills

An agent skill "improve a page's SEO" (audit, apply the suggested patch, re-check) belongs with the plugin. Proposal (audit G3): `skills: [new URL('./skills/seo/SKILL.md', import.meta.url)]`, served at `/v1/skills` and as MCP resources only where the plugin is enabled.

### N8. Studio tool page placement

`tools` land in one sidebar group. SEO would like a "Settings › SEO" entry (sitemap and robots settings next to Languages & URLs). Proposal: `tools: [{ …, placement: 'settings' }]`.

### N10. Plugin-to-plugin calls

SEO's robots.txt should include the GEO plugin's AI crawler rules, and its JSON-LD should sit next to GEO's Article and FAQ markup. A plugin cannot call another plugin's routes or functions on the server, so SEO only reads whether GEO is enabled (through the host app), sends `Link: </plugins/geo/:pid/robots>; rel="related"` from its robots routes, and the Next helper and the Studio merge both responses. Proposal: `ctx.plugins.call(name, method, path, query?)` that runs another enabled plugin's route in-process with the caller's access, or named exports between plugins (`exports: { robotsRules(ctx, site) }` reachable as `ctx.plugins.get('geo')?.robotsRules`).

**Status (0.30, TES-327).** Done as `ctx.plugins.call(name, method, path, { query, body })`, for the plugins a plugin declares in `calls` (the manifest says `"calls": ["geo"]`). The robots routes include GEO's AI crawler rules and `/meta` (and `seo_meta`) includes GEO's JSON-LD for published pages. The `Link` header, the GEO fetch in the Next helper and the Studio, and `jsonLd(meta, …more)` are gone.
