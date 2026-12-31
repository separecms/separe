### Fixed
- **Content types hidden from search engines leave the sitemap.** A type with "Hide this type's pages from search engines" (`types[].noIndex`) or "Hide the archive" (`noIndexArchive`) in the site settings had `noindex` on its pages but stayed in `sitemap.xml` and the news sitemap. The sitemap check names the reason `type_noindex`.
- **llms.txt respects "Hide from search engines".** A page with the switch on (`seo.noIndex`), or of a content type hidden in the site settings, was still listed in `llms.txt` and `llms-full.txt`, and the citation check called it indexable. Both now read the same setting as the page's robots tag, and list the page as left out (`noindex`).
- **"Check my site" names the right cache tag** (`separe:<project>:seo`) and helper (`seo.llmsTxt`) in its advice.
