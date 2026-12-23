## SEO, Languages & URLs and Feeds settings

Summary:
- Simpler settings: SEO has 6 pages instead of 12, Feeds has two tabs, and Languages & URLs works out what it can by itself.
- One switch per type decides whether the sitemap lists it, in Settings › Languages & URLs.
- Breaking: the SEO option `panelTypes` is gone, and the SEO settings pages `markdown` and `readiness` moved into `crawlers` and `content`.

### Changed

- **SEO settings** (TES-958). Six pages: Content types, Analysis, Sitemap and robots.txt, Structured data, Site verification, and AI crawlers. llms.txt, llms-full.txt, Templates and Brand are links straight to the tool that edits them. Rare options are folded under Advanced, which opens by itself when one of them is set for the project or the server.
- **The AI readiness panel** shows on the types SEO applies to, like every other SEO feature.
- **Languages & URLs** (TES-964). The text direction comes from the language tag. The trailing slash is under Advanced, and Detect language on / shows only with "Prefix every language". A stored `dir` that differs from the tag, and `xDefault: "none"`, keep working and show with a button back to the default.
- **Sitemap per type** (TES-964). The switch is in Settings › Languages & URLs › Permalinks › Options. A type the sitemap leaves out says so in its row, also when the schema or the SEO settings leave it out. A stored `sitemap.types[].exclude` keeps working, and **Move here** turns it into the switch. A single website's exception stays in its SEO sitemap settings.
- **Feeds** (TES-963). Every feed is served in all formats, so there is no question about them; a project that stored fewer sees which, with a button to serve all. Where feeds are served, the settings per site and WebSub are under Advanced on Website feeds. The types that cannot have a feed are one line with the reasons.
- **Plugin settings pages**: `part` in the manifest takes a list, for a page that several parts share. Pages edited in a plugin's own tool are links instead of tabs.

### Fixed

- Switching a type's sitemap entry off and on in Languages & URLs keeps its stored `priority` and `changefreq`.
- An option under Advanced with a problem opens the group, so the message is visible.

### Upgrade notes

- The SEO option `panelTypes` has no effect. To show or hide the AI readiness panel on a type, use **Settings › Modules & plugins › SEO › Configure › Content types** (`seo_configure { "types": { "<type>": true } }`). The list is shared with the SEO tab, the audit and the sitemap.
- Scripts and agents that call `update_plugin_settings` or `PUT /v1/projects/:pid/plugins/seo/settings/<page>` with the page `markdown` use `crawlers`. With the page `readiness`, they use `content` (`summaryField`, `authorField`, `authorTypes`, `publishedField`) or `crawlers` (`freshnessMonths`). The stored values stay.
- The address `settings/feeds/delivery` in the Studio is gone; open `settings/feeds`.
