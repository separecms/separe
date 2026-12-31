### Fixed
- **Content types hidden from search engines leave the sitemap.** A type with "Hide this type's pages from search engines" (`types[].noIndex`) or "Hide the archive" (`noIndexArchive`) in the site settings had `noindex` on its pages but stayed in `sitemap.xml` and the news sitemap. The sitemap check names the reason `type_noindex`.
