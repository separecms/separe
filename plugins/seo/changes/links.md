### Added
- **Broken links** (**SEO › Audit › Links**, `seo_audit { links: true }`, `GET /links`): links on the published pages that go to a missing page, to a document that is not published or through a redirect, with the pages they are on. For a page that moved it proposes the redirect. The SEO analysis and the site audit name them too ([guide](docs/guides/seo/links.md)).
- **Check links to other websites** (`externalLinks`, off by default): a daily background job asks whether they still answer. Only links of published, public pages are asked, through the outbound guard.
