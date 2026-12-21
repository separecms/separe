# Changelog: Share images

All notable changes to the `og` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

## [Unreleased]

## [2.16.0] - 2026-12-21

### Changed
- **The Share images page uses the width of the window**, like every tool page in the Studio: its title starts at the same left edge as the built-in tools instead of in a centred column.

## [2.15.0] - 2026-12-17

### Changed
- **`og_configure` and `og_install_font` always wait for a person.** An agent's change to the plugin's settings (`update_plugin_settings`) waits too. Dry runs still run at once. The real call waits in the project's Tasks, whatever the agent policy says ([Agent boundaries](../../docs/reference/permissions.md#agent-boundaries)). The `og` skill says so.

## [2.14.1] - 2026-12-09

### Fixed
- **Cards of taxonomy terms.** A card mapping that reads `$lang`, such as a taxonomy's preview title `separe::locale(title, $lang)`, gets the card's language. Such types had no card (`/info` answered `query_parse_error`), and their pages fell back to another share image.

## [2.14.0] - 2026-12-08

### Changed
- The two font upload buttons of the settings share one upload routine.

## [2.13.1] - 2026-12-08

### Fixed
- Source comments describe the behaviour only, without dated notes.

## [2.13.0] - 2026-12-07

### Changed
- Source comments and older changelog entries no longer carry notes about who decided what and when. Nothing behaves differently.

## [2.12.0] - 2026-12-07

### Changed
- **Agent runs.** `og_templates`, `og_preview`, `og_regenerate` and `og_configure` never go online and are marked `egress: false`: an AI run that read untrusted input calls them without waiting for a person. `og_install_font` (it downloads from Google Fonts) still waits.

## [2.11.0] - 2026-12-06

### Changed
- The page has the same width as the other SEO tabs, so the content does not jump when you switch between them.

## [2.10.0] - 2026-12-04

### Changed
- **Agent hints.** The `og` tool hints and skill call `update_plugin_settings { plugin: "og", section, values }` (the core tool names a settings page `section`).

## [2.9.0] - 2026-12-02

### Changed
- **One write path for options.** `og_configure` switches document types only (`types`, `dryRun`; the answer has `appliesTo`); templates and the brand are the settings pages `templates` and `brand` (`update_plugin_settings`). The `POST /plugins/og/:pid/configure` route is gone, and the Share images tool saves through the two pages.
- **Applies to on every write path.** A settings page or settings file that turns on a private type, names an unknown type or contradicts a type's `options.og` is refused with `422 invalid_options`.
- `og_templates` is short by default: one line per type (`covered`, `reason`, `source`, `template`). `type` returns one type in full, `detail: true` every type and the suggested Google Fonts.

### Fixed
- A document id that does not exist answers with a hint (find it with `query` or `search_documents`).

## [2.8.1] - 2026-11-26

### Security
- **Share-card styles never load a URL from document text.** A custom template could bind a value such as `{{eyebrow}}` into a style like `backgroundImage`; `url()` was refused in the template itself but not in the bound text, so a document's text could make the renderer fetch a remote URL. A style value whose bound text holds `url()` or `image-set()`, or a backslash from a value, is now left out of the card, and a template's own styles may not use `image-set()` or a backslash either. The built-in templates are unchanged (TES-605).

## [2.8.0] - 2026-11-23

### Changed
- Texts that name the Studio's server administration say **Server admin** (it was *Admin*), as the Studio does since its top bar was reorganized: for example *Server admin › Modules & plugins* and *Server admin › AI*.

## [2.7.1] - 2026-11-20

### Fixed
- **A share card without a private image.** A public document whose image is a private file (`private-image-…`) gets its card drawn as if it had no image (the fallback image, or none); a private logo or fallback image in the settings is left out the same way. `/info` and the card agree, and the card no longer answers `403 plugin_private_asset` to signed-in callers or comes out incomplete for visitors (TES-532).

## [2.7.0] - 2026-11-19

### Changed
- The Share images page is a tab of the **SEO** page (`parent: 'seo/seo'`, Insights section) and the one editor of the look: the settings pages **Templates** and **Brand** link there (`tool`) (TES-517).
- The server-wide **Look** page and the settings sample card (`settingsPreview`) are gone (Separe 0.70: plugin options are per project); the `separe.config.*` entry gives every project its defaults.

## [2.6.0] - 2026-11-19

### Changed
- The known languages come from `settings.i18n` and `sites[].i18n`; project settings and sites no longer have `locales` (Separe 0.69).

## [2.5.0] - 2026-11-18

### Changed
- **Where the settings are.** The README and the hints name the new place of the plugin's settings in the Studio: **Configure** on its card in Settings › Modules & plugins (and in Admin › Modules & plugins for the server-wide values). The addresses did not change.

## [2.4.0] - 2026-11-17

### Added
- **The settings explain themselves.** Admin › Plugin settings › Share images and the project's settings start with what share cards are and where they show, and link the guide.
- **Template gallery.** The default template is a choice of picture cards (Standard, Split, Banner, Minimal), drawn by the real renderer; on project pages it adds the templates your schema defines. A template per document type is a grouped list with a template each.
- **Font picker.** Heading and body fonts are specimen cards: the bundled families, Google fonts installed in the project and uploaded font files, with **Add a Google font** and **Upload a font file**. No more typing family names or file ids.
- **Live sample card** on the server-wide **Look** page and the project **Brand** page: a sample page drawn with the unsaved template, colours, fonts and (in a project) logo (`settingsPreview`).

### Changed
- **License.** The plugin is now under the GNU AGPL v3 (`AGPL-3.0-only`), like the Separe server. It was MIT. Nothing changes in how it works ([License](../../docs/getting-started/license.md)).
- The server-wide page is called **Look**; the project's **Brand** page groups name and logo, colours, fonts and the fallback image. Plain labels and descriptions for every setting; "Image area without an image" is under Advanced.

### Fixed
- **A share card drawn without its image no longer sticks.** When an image of the card could not be read, the card is served with `Cache-Control: no-store` and `X-Separe-Og: incomplete`, and it is not kept on disk; a minute later the next request draws it again with the image. Before, it stayed until **Render all again**.
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).
- Colour settings showed `#ff8800` instead of the colour cards use. They now show the real default (#ffffff, #111827, #4b5563, #2b3fd8, #e5e7eb) or the server's colour.

## [2.3.0] - 2026-11-17

### Changed
- **Settings screens.** Templates and Brand (name, fonts, colours, logo and fallback image, per website) under Settings › Plugin settings › Share images; server-wide template, colours and fonts in Admin › Plugin settings. The Share images page has a **Settings** button.

## [2.2.0] - 2026-11-17

### Changed
- **Types with per-document visibility get share cards.** A type with `perDocumentVisibility` is no longer treated as private: its public documents get cards, and a private document has no card (404).

## [2.1.0] - 2026-11-17

### Changed
- The website routes use `api.context(c, { permission: 'public' })` instead of a query that only checked access.

### Fixed
- **A card URL serves the card it was made for.** `…/info?site=` or `?lang=` for another site or language than the document's own returned a URL without them, so the card showed the first site's name and theme (or the default language) and was not cached as immutable. The URL now carries `&site=` and `&lang=` in that case. URLs of a document's own site and language are unchanged.
- A card URL whose document id has a stray `%` answers `404`, not `500` (and no longer counts as a plugin failure).
- An image that cannot be read for a moment is no longer remembered as missing for the next cards.

### Security
- **An unknown `?lang=` is ignored.** The public card and info routes made a new card version (a render and a file) for every spelling of `lang`. Only languages of the project count now.
- **Rendering is limited.** Two cards render at once and up to 40 wait; beyond that a request answers `503 og_busy` instead of piling up in memory.

## [2.0.0] - 2026-11-16

### Added
- **Applies to: one list of the document types that get cards.** The **Share image** tab shows only on those types. Types and templates lists every type by title with its name and why it gets cards or not; **Settings › Plugins › Share images › Applies to** shows the same list. `og_configure` and `POST /plugins/og/:pid/configure` take `types: { "tag": false, "author": true }` (`null`: back to the default, on for types with a URL) and return every type's `covered`, `source` and `reason`.

### Changed
- **Breaking:** the options `types` and `excludeTypes` are replaced by `appliesTo: { on, off }`, which stores only the types that differ from the default. Migration: put a left-out type in `appliesTo.off` (or `og_configure { "types": { "tag": false } }`); types with a URL get cards by default. `og_templates` reports the old keys while they are set. The reasons `listed`, `not_listed` and `excluded` are now `turned_on` and `turned_off`, and every type has a `source` (`private`, `code`, `settings`, `default`).
- **Private types never get share images**, not even a preview (`422 og_private_type`); `options.og` other than `false` on a private type fails the deploy, and `og_configure` refuses to turn one on. In the Studio they show the lock and their switch is off and disabled.
- The skill's preview example names the demo's blog site (*Separe Journal*) instead of a removed example project.
- **Share images sits in the sidebar's SEO & AI section** (`section: 'seo'` on its Studio tool) instead of the Developer group.
- **Types and templates and Settings › Plugins › Share images › Applies to group the types like Content:** the structure's folders, order, titles and icons, a summary per group ("2 of 6 get cards"), and **Form submissions** collapsed with the lock. Each row keeps its switch and template.

## [1.2.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [1.1.0] - 2026-11-15

### Added
- The preview route (`?siteName=`) and `og_preview` (`siteName`) try a site name without saving.
- Google Fonts: an admin picks any Google Fonts family for the heading or body font (**Google font** on the Share images page, `POST /plugins/og/:pid/fonts/google`, MCP `og_install_font`). The server downloads its regular and bold TTF files once from `fonts.googleapis.com` and `fonts.gstatic.com` (the plugin's only outbound hosts; only the family name is sent) into the media library, and cards render from them offline. A family without a bold weight uses its nearest weight. New errors: `og_font_unknown`, `og_font_unreachable`, `og_font_unusable`, `og_font_weight_unavailable`.
- `og_templates` returns `googleFonts` (installed and suggested families) and lists a theme font that is not installed in `issues`.

### Changed
- The **Share images** page is redesigned: a short "How share images work" intro with a link to the guide; settings grouped into Brand, Colours, Fonts, "When a document has no image", Types and templates, and Templates; every setting says what it changes on the card; a reset to the default per value; locks explain which template or type sets a value; the preview shows the template, its size and where the settings show; a save bar with **Save changes** and **Discard**.

### Fixed
- The preview on the **Share images** page now follows every unsaved setting, not only the theme: the site name, and under **As configured** the default template and the template per type (unless the schema sets the type's template).
- The hint for a missing card renderer names the version to install: `npm install satori@0.33.5`.
- A long document title no longer makes the preview's document select overlap the template select: titles are truncated, with the full title on hover.

## [1.0.0] - 2026-11-15

### Added
- Initial release: generated share images (og:image) for documents from templates (built in, or `defineOgTemplate()` in the schema), with a Share images settings page, a Share image view in the editor, routes, MCP tools and a skill.
