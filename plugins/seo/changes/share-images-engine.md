### Added
- **What networks show.** The **Share image** tab shows the page as Facebook, LinkedIn and X show it once the draft is published, and where the picture comes from. **SEO analysis** and an empty **Social image** field show the same picture (`GET /plugins/seo/:projectId/share`).
- **Notes on a card.** The preview, `seo_card_preview` and `/cards/preview?json=1` say what a card leaves out: emoji, letters no font has, a missing title.
- **Warnings about a template.** The Share images page and `seo_card_templates` list styles, fonts and colours of a schema template that are not drawn, and a type whose template does not exist.
- **More scripts.** Greek, Cyrillic, Vietnamese, Hebrew and Thai are drawn without a font of your own. Hebrew and Arabic start at the right.
- `{{theme.onAccent}}` in templates: a text colour people can read on the accent colour. The Split template uses it.

### Changed
- **Satori 0.67.1** draws the cards, two to three times as fast. With Satori installed by hand next to `@separecms/server`, install this version.
- **Crop and hotspot** of an image decide what the card shows of it.
- **Many cards at once.** 64 requests wait for up to 8 seconds, previews go first and projects take turns. A refused request gets `Retry-After`.
- **The cache of cards** drops the least recently used ones, beyond 5,000 per project and 2 GB per server.
- A card without a title shows the site's name, never the document's id.

### Fixed
- The metadata of a private dataset names no share picture, because a network cannot fetch it. The Studio and `noPicture` in `/meta` say why.
- Unpublishing or changing a document purges its card at a CDN that purges by cache tags.
- Long words break instead of running out of the card, and the logo for dark backgrounds is used where the logo stands on a dark colour.
