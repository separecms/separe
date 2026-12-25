### Added
- **Markdown at the page's own URL.** `seo.negotiateMarkdown(request)` (`separe/next/seo`) answers clients that prefer `text/markdown` to HTML, such as coding agents. A page without Markdown answers with its HTML.
- **`<link rel="alternate" type="text/markdown">`** in the metadata of a page that has a Markdown version (`alternates.markdown` in `GET /plugins/seo/:projectId/meta`).

### Changed
- `markdownRewrite` handles `/page.md` addresses only. `Accept: text/markdown` is `seo.negotiateMarkdown`.
- Markdown of a paid article (`isAccessibleForFree` off) has the title, the summary and the byline only.

### Fixed
- Switches and numbers of a document are no body text in its Markdown.
- The Markdown of a translation asked for by its id names the URL of its own language.

### Security
- **Private fields and private authors** stay out of Markdown pages, `llms.txt`, `llms-full.txt`, JSON-LD and page metadata, also when the website reads with a token that sees them.
