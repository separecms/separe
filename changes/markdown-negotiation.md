## Markdown pages for agents

Summary:
- Security: **Markdown pages, llms.txt, JSON-LD and page metadata** never hold private fields or private authors, also when the website's token reads them.
- Added: **Markdown at the page's own URL** for agents that send `Accept: text/markdown`, and a link to it in the page's head.
- Breaking: `markdownRewrite` handles `/page.md` addresses only; add `seo.negotiateMarkdown` to `proxy.ts`.

### Upgrade notes
- Only for a Next.js website that calls `markdownRewrite`: add `const md = await seo.negotiateMarkdown(request); if (md) return md` after it in `proxy.ts`, and make `proxy` async. Without it, `Accept: text/markdown` gets the HTML ([Next.js setup](docs/guides/geo.md#nextjs-setup)).
- If your website reads with a token that has `content:private-fields` or `admin`, check caches and copies of its Markdown pages and `llms-full.txt` for texts of private fields. A website needs `content:read` only.

### Added
- **`seo.negotiateMarkdown(request)`** ([Markdown at the page's own URL](docs/guides/geo.md#markdown-at-the-pages-own-url)). Pages without Markdown answer with their HTML, and no shared cache keeps the Markdown.
- **`visibility: 'public'`** in a plugin's `ctx.content.query`: only what an anonymous visitor may see of what the caller reads ([Plugin context](docs/reference/plugin-api/context.md)).

### Changed
- The Markdown of a paid article (`isAccessibleForFree` off) has the title, the summary and the byline only.

### Security
- **What a website publishes for agents and search engines** is read as an anonymous visitor sees it, for every caller. A token with `content:private-fields` put private fields and the names of private authors into Markdown pages, `llms-full.txt`, JSON-LD and page metadata ([What Markdown never shows](docs/guides/geo.md#what-markdown-never-shows)).
