Summary:
- Added: share card templates made of blocks in the Studio, with a live preview, and fields such as a price on the card.
- Added: share cards for lists and app pages, a picture of its own for one page, and Redraw for a page, a type or a website.
- Changed: SEO › Share images is one page with the look, one list of where cards are made, and one Save.

### Added
- **Templates of blocks.** **SEO › Share images › Templates** makes a template from a logo, texts, the author, the date and fields of the type, next to the card of a real page. Private fields are never offered or drawn. Agents use `seo_card_template` and try one with `seo_card_preview { layout }` ([Share images](docs/guides/share-images.md#make-a-template-in-the-studio)).
- **Cards for lists and app pages**, such as `/blog` and `/contact`. Off until you turn a page on.
- **A picture of its own.** The **Share image** tab of a document takes one, or goes back to the drawn card.
- **Redraw.** A page, a type or a website gets picture addresses that networks have never seen. Types and websites first say how many published pages change. `seo_card_regenerate` does the same.
- **A picture in a tool's answer.** `seo_card_preview` returns the card as an MCP image, and a plugin's tool can do the same with `image: { mimeType, base64 }`.
- **For plugins:** `ctx.schema.publicFields()`, `ctx.schema.isPublic()` and `ctx.purge()` on the server; `ImagePicker`, `SaveBar`, `useUnsavedChangesGuard`, `useDocument().savedAt` and `setField` of document views in the Studio.

### Changed
- **SEO › Share images** shows where the logo, colours and fonts come from, one list of types and pages with their templates, and one **Save** that says how many published pages get a new picture. Two people who change the same setting are told.
- **`seo_card_preview`** returns the picture unless `includeImage` is `false`.

### Fixed
- The previews of **SEO analysis** and **Share image** follow an edit as soon as it is saved, without opening the document again.
- Choices shown as a segmented control have no stray line at their right end.
