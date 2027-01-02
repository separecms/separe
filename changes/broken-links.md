Summary:
- Added: **SEO › Audit › Links** finds links that lead nowhere and proposes redirects for pages that moved. Links to other websites are checked once a day when you turn it on.
- Changed: on large sites the sitemap after a publish no longer holds up other requests, and **Unlinked pages** reads every page.

### Added
- **Broken links:** links on the published pages to a missing page, to a document that is not published or through a redirect, in the Studio, in the SEO analysis and for agents (`seo_audit { links: true }`). A page that moved gets a proposed redirect. Links to other websites are checked in the background where an admin turned it on ([Broken links](docs/guides/seo/links.md)).

### Changed
- **The sitemap of a large site** is built in steps and reads only the pages that changed. At 50,000 pages the first sitemap after a publish takes 0.6 s (before: 2.1 s), and other requests wait at most 0.2 s (before: 2.1 s).
- **Unlinked pages** and the number of links to a page cover every page of a site, not the first 3,000.
