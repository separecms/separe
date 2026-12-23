## Share cards drawn by Satori 0.67.1

Summary:
- Changed: share cards use an image's crop and hotspot, more scripts and readable colours, and are drawn two to three times as fast.
- Added: the Studio shows the picture networks get for a page, and says why when there is none.

### Added
- **What networks show.** A document's tabs **Share image** and **SEO analysis** show the page as Facebook, LinkedIn and X show it once the draft is published, and where the picture comes from. A private dataset names no picture, because a network cannot fetch it; the Studio and `noPicture` in the metadata say so.
- **`{{theme.onAccent}}`** in templates of `separe/og`: a text colour people can read on the accent colour.

### Changed
- **Share cards** are drawn by Satori 0.67.1, which the Docker image has. Two are drawn at once, 64 wait for up to 8 seconds, and a refused request gets `503` with `Retry-After`.
- **The cache of share cards** keeps 5,000 per project and 2 GB per server, and drops the least recently used first.

### Upgrade notes
- **Satori installed by hand** next to `@separecms/server`: install the new version. The former one still draws the cards, but slower, and long words can run out of the card.

  ```bash
  npm install satori@0.67.1
  ```

- **Every card is drawn again** the first time it is asked for, and its address changes. Addresses that are already shared keep working.
- **Your own templates:** `display: grid`, `position: fixed`, `zIndex` and `calc()` were ignored and take effect now. Look at the cards on **SEO › Share images**, which also lists styles that are not drawn.
