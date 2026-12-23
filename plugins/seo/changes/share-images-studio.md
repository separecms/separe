### Added
- **Templates of blocks** (`cardTemplates`): logo, texts, author, date, a line and fields of the type, saved in the project. The builder shows the card of a real page while you edit, and moves blocks with the mouse or the keyboard. A private field, or one a page hides, is never drawn.
- **`seo_card_template`** saves, changes and deletes one, with a dry run, a revision and warnings. `seo_card_preview` tries an unsaved `layout`.
- **Cards for pages without a document** (`cardPages`): the list of a type, a page of the app, the start page. Off by default.
- **Own picture** and **Redraw** on the **Share image** tab, and a preview of chat apps.
- **Redraw…** on the Share images page: one page, a type, a website or everything, with the number of pages before you click.

### Changed
- **The Share images page** has one list, **Where cards are made**, for types and pages, and one **Save** for everything. It says when somebody else changed the same setting.
- **`seo_card_regenerate`** gives cards a new address and says how many pages change. It takes `site` and `pageKey`; `limit` is gone.
- **`seo_card_preview`** returns the picture as an MCP image; `includeImage: false` leaves it out.
- Shorter descriptions of the MCP tools. The [skill](../skills/seo/SKILL.md) has the details.

### Fixed
- The previews of the document tabs follow an edit as soon as it is saved.
