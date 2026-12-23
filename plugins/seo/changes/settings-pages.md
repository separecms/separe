### Changed

- The settings have six pages: Content types, Analysis, Sitemap and robots.txt, Structured data, Site verification, and AI crawlers. llms.txt, llms-full.txt, Templates and Brand are links to the tool that edits them. Rare options are under Advanced.
- The page `content` also holds the fields the AI readiness checks read, and shows while Search or AI visibility is on. The page `crawlers` also holds the Markdown options and the freshness check. The pages `markdown` and `readiness` are gone.
- The AI readiness panel shows on the types SEO applies to.
- Whether the sitemap lists a type is set in Settings › Languages & URLs. The sitemap settings show the result and the reason. One site can still leave a type out for itself.

### Removed

- The option `panelTypes`. A stored value has no effect; `seo_settings_check` reports it.

### Fixed

- AI visibility › llms.txt: a stored "several languages in one file" choice stays visible when the project has one language or one site left.
