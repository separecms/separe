---
updated: 2026-12-24
---

# Share images reference

This page lists every key, binding, setting, route, MCP tool and error of **Share images**, a part of the built-in [SEO plugin](../guides/seo.md) (`seo.images`). To set it up, read the [Share images guide](../guides/share-images.md).

**On this page**

- [Type options](#type-options)
- [Templates](#templates)
- [Blocks](#blocks)
- [Theme tokens](#theme-tokens)
- [Settings](#settings)
- [Google Fonts](#google-fonts)
- [Where each value comes from](#where-each-value-comes-from)
- [HTTP routes](#http-routes)
- [MCP tools](#mcp-tools)
- [Errors](#errors)
- [Rendering and cache](#rendering-and-cache)

## Type options

`options.og` on a document type, deployed with the schema. Types: `OgTypeOptions` in `separe/og` (also on `TypeDef.options.og` in `separe/schema`).

```ts
options: { og: false }                 // no card for this type
options: { og: true }                  // cards with the defaults
options: { og: { template, title, subtitle, eyebrow, image, alt, theme, prefer } }
```

Keys (all optional):

- **`template`**: `standard`, `split`, `banner`, `minimal`, or a `defineOgTemplate()` object. The object is inlined in the deployed schema. Two types may share one template; the same name with two different bodies is refused.
- **`title`**: a GROQ-lite expression. Default: the type's `preview.select.title`, else `title`, `name` or `headline`.
- **`subtitle`**: default: the first of `seo.metaDescription`, `excerpt`, `description`, `summary`, `subtitle`, `intro` and `lead` that the type has, as `coalesce(…)`.
- **`eyebrow`**: default: the type's title.
- **`image`**: an expression that returns an image. Default: the featured image, else `mainImage`, `image`, `cover` or `heroImage`, else the first top-level image field.
- **`alt`**: `og:image:alt`. Default: `"<title> – <site name>"`.
- **`theme`**: [theme tokens](#theme-tokens) fixed for this type.
- **`prefer`**: `card` (default) or `image`. With `image`, the SEO plugin uses a document's own image first and the card only for documents without one.

Expressions run on the document like a projection:

```groq
category->title
coalesce(excerpt, body[0].children[0].text)
"Blog · " + category->title
```

Localized values are read in the document's language, and Portable Text becomes plain text. Values are cut to 300 characters.

Checks at deploy (`422 invalid_schema`, paths under `types[i].options.og`):

- unknown keys, a `prefer` other than `card` or `image`;
- an expression that does not parse;
- an unknown template name, a template named like a built-in, two bodies for one name;
- every problem of an inline template ([Templates](#templates));
- `options.og` on an object type;
- `options.og` other than `false` on a private type: private types never get cards.

A change to `options.og` is the schema change `type_options_changed` ([Schema changes](schema/checks-and-changes.md#schema-changes-and-impact)).

## Templates

`defineOgTemplate(def)` from `separe/og` checks a template and returns it. A mistake throws with every problem and its path.

Keys:

- **`name`** (required): `^[a-z][a-zA-Z0-9-]{0,47}$`.
- **`title`**, **`description`**: shown in the Studio and in `seo_card_templates`.
- **`size`**: `{ width, height }`, 200–2400 × 100–2400. Default 1200 × 630.
- **`format`**: `jpeg` (default, quality 82) or `png`.
- **`theme`**: [theme tokens](#theme-tokens) the template fixes.
- **`root`** (required): the card, one element.

Elements are `{ type, props }`, built with `h(type, props, ...children)` or JSX (`jsxImportSource: 'separe/og'`):

- **Types**: `div`, `span`, `p` and `img`.
- **Props**: `style` (camelCase CSS), `children`, `src`, `width`, `height`, `alt`, `$if`, `$unless`.
- **`img`**: `src` is a binding, never a URL: `{{image}}`, `{{logo}}`, `{{theme.logo}}` or `{{theme.fallbackImage}}`.
- **Styles**: strings, numbers or `fit()`. `url()`, `image-set()` and a backslash (a CSS escape) are refused.
  - `{{image}}` in an `img` with a `width` and a `height` in pixels and `objectFit: 'cover'` is cut to that box around the image's hotspot, inside its crop. Elsewhere only the crop is applied. A field that sets neither uses the crop and hotspot of the file in the media library.
  - A long word breaks at the end of the line, unless `overflowWrap` or `wordBreak` is set.
  - Text whose first letter is Hebrew or Arabic gets `direction: 'rtl'`, unless the element sets `direction` or `textAlign: 'left'`.
  - The rule holds after the bindings are filled in too. A style value whose bound text holds `url()` or `image-set()`, or a backslash from a value, is left out of the card. A document's text can never make the renderer load a URL.

Bindings, in any string (text, styles, `src`):

- `{{title}}`, `{{subtitle}}`, `{{eyebrow}}`, `{{alt}}`;
- `{{image}}`: the document's image, else the fallback image;
- `{{logo}}`;
- `{{date}}`: the publish date (`publishedAt`, else the creation date), formatted in the document's language;
- `{{site.name}}`, `{{site.host}}`, `{{type.title}}`;
- `{{theme.<token>}}`: every [theme token](#theme-tokens). Fonts become the family names to use in `fontFamily`;
- `{{theme.onAccent}}`: the text colour for the accent colour. It is `background`, else `text`, else white or `#111827`: the first with a contrast of 3 or more.

Conditions and sizes:

- **`$if: '<value>'`** renders the element only when the value is not empty. **`$unless`** is the opposite.
- **`fit('<value>', [[minLength, size], …])`** is the size of the last step whose minimum length the value reaches. In JSON:

  ```json
  { "$fit": "title", "steps": [[0, 72], [40, 56]] }
  ```

Limits: 300 elements and texts, 16 levels, 64 KB of JSON.

Other exports of `separe/og`: `h`, `Fragment`, `slot(name)` (`"{{name}}"`), `fit`, `checkOgTemplate`, `checkOgTheme`, `checkOgTypeOptions`, `bindOgTemplate` (the tree with values applied, as Satori renders it), and the constants `OG_VALUES`, `OG_THEME_KEYS`, `OG_BINDINGS`, `OG_ELEMENTS`, `OG_SIZE`, `OG_LIMITS`.

The built-in templates:

- **`standard`**: logo and site name, eyebrow, title and subtitle on the left; the image down the right edge (full width without an image).
- **`split`**: the image on the left half; the text on a panel in the accent colour, in `{{theme.onAccent}}`.
- **`banner`**: the image full bleed with a dark gradient; the title in white; the logo on a chip.
- **`minimal`**: type only, with an accent rule.

## Blocks

A template made in the Studio or with `seo_card_template` is a `layout`, stored in the option `cardTemplates` as `{ name, title?, description?, layout }`. `checkOgLayout(layout)` in `separe/og` checks one.

```json
{
  "image": { "place": "right", "size": "half" },
  "ground": "background",
  "top": [{ "block": "logo" }, { "block": "siteName" }],
  "middle": [
    { "block": "eyebrow" },
    { "block": "title", "size": "l", "lines": 3 },
    { "block": "field", "field": "price", "before": "€ ", "after": " a month" }
  ],
  "bottom": [{ "block": "siteAddress" }]
}
```

The keys of a layout:

- **`image`**: `place` is `right`, `left`, `behind` or `none`; `size` is `third` or `half` for `right` and `left`.
- **`ground`**: the colour behind the text, `background` (default) or `accent`.
- **`top`**, **`bottom`**: a row of up to 3 blocks.
- **`middle`**: up to 6 blocks, one under another.

The blocks:

- **`logo`**, **`siteName`**, **`siteAddress`**, **`eyebrow`**, **`author`**, **`date`**, **`line`** have no keys of their own.
- **`title`**: `size` (`s`, `m`, `l`) and `lines` (1 to 5). Only in `middle`, once.
- **`subtitle`**: `lines` (1 to 4). Only in `middle`, once.
- **`text`**: `text`, one line of up to 80 characters.
- **`field`**: `field`, the name of a top-level field of the type; `before` and `after`, up to 20 characters each. References show the title of their document, dates and numbers follow the language of the page.

A block without a value is left out, with its `before` and `after`. So is a field that is private, that its type hides on that page, or that the type does not have.

Text of a layout cannot hold `{{values}}`. A wrong layout answers `422 seo_invalid_template` with every problem and its path in `details`.

A name is `^[a-z][a-zA-Z0-9-]{0,47}$` and not one of the built-in ones. A project keeps up to 50 templates.

## Theme tokens

- **Colours** (CSS colours): `background`, `text`, `muted`, `accent`, `fallbackBackground` (behind the image area when there is no image).
- **Fonts**: `headingFont`, `bodyFont`. `Inter`, `Funnel Display`, `Source Serif 4`, an [installed Google font](#google-fonts) by its family name (`Playfair Display`), or the id of a TTF, OTF or WOFF file in the media library (`file-…`). A family that is not installed renders in Inter, and `seo_card_templates` lists it in `issues`.
- **Images** (image ids, `image-…`): `logo`, `fallbackImage`.

`Inter` and `Source Serif 4` have Latin, Greek, Cyrillic and Vietnamese letters, `Funnel Display` has Latin ones. What a font lacks comes from Inter; Hebrew and Thai from Noto Sans.

Defaults: white background, `#111827` text, `#4b5563` secondary text, `#2b3fd8` accent, `#e5e7eb` fallback background, Inter for both fonts and no fallback image. The default logo is the project's own [Brand](../guides/branding.md#share-cards) logo (the plan names its source `brand`), and its logo for dark backgrounds when the template puts the logo on a dark colour; without one, no logo.

## Settings

They are project options of the SEO plugin, on the settings pages `templates` and `brand`.

- **People** edit them on the **Share images** tab of **SEO**. **Settings › Modules & plugins › SEO › Configure** links there (**Templates and Brand**).
- **Agents** use `update_plugin_settings` (`PUT /v1/projects/:pid/plugins/seo/settings/<page>`), and `seo_card_types` for which types get cards.
- **A server** gives every project its defaults in the plugin's `separe.config.*` entry:

  ```js
  { use: 'builtin:seo', options: { template, accent, … } }
  ```

The options:

- **`cardTypes`**: `{ on: [...], off: [...] }`, the types that differ from the default ([Which types get cards](../guides/share-images.md#which-types-get-cards)). `on` lists types without a URL that get cards anyway; `off` lists types with a URL that get none.
- **`template`**: the default template (default `standard`).
- **`typeTemplates`**: `[{ type, template }]`, a template per type. It wins over the schema's `options.og.template`; without a row, the type has the one of its schema.
- **`cardTemplates`**: the templates made in the Studio, `[{ name, title?, description?, layout }]` ([Blocks](#blocks)).
- **`cardPages`**: `[{ page, template? }]`, the pages without a document that get a card. `page` is `archive:<type>`, `app:</path>` or `start`. Default: none.
- **`cardSiteName`**: the name on the card. Empty: the website's name (**Settings › Websites**), else the project name.
- **The theme**: `background`, `text`, `muted`, `accent`, `fallbackBackground`, `headingFont`, `bodyFont`, and the image options `logo` and `fallbackImage` (`{ _type: 'image', asset: { _ref } }`).

`cardSiteName` and the theme are [per site](plugin-api/options-and-hooks.md#per-site-options): `sites: [{ site, …values }]`.

Types with `options.og` in the schema ignore `cardTypes`. Private types and form types never get cards.

## Google Fonts

An admin installs a Google Fonts family once. Then a theme names it like a bundled font.

- **Install:** the Studio's **Google font** button, `POST …/cards/fonts/google` or `seo_card_font`.
- **Hosts:** the server asks `fonts.googleapis.com` (the CSS API) for the family's TTF files and downloads them from `fonts.gstatic.com`. Only the family name is sent. These are the plugin's only outbound hosts (`network.hosts` in its manifest).
- **Weights:** regular (400) and bold (700), the weights the built-in templates use. A family without one of them uses its nearest weight; the answer lists it in `substituted`.
- **Storage:** the files are font assets in the dataset's media library (`<Family> <weight> (Google Fonts)`), recorded in the plugin's store per dataset. Cards render from them offline. Installing again reuses the same files.
- **Datasets:** a family is installed per dataset. In another dataset it renders in Inter until you install it there too (`issues` says so).
- **Licence:** Google Fonts are under the SIL Open Font License or the Apache License 2.0. Both allow images such as share cards.

`seo_card_templates` returns `googleFonts` (`installed` always, `suggested` with `detail: true`):

```json
{
  "installed": [
    {
      "family": "Playfair Display", "source": "google", "inDataset": true,
      "weights": { "400": 400, "700": 700 },
      "assets": ["file-…", "file-…"], "datasets": ["production"]
    }
  ],
  "suggested": [{ "family": "Roboto", "category": "sans" }],
  "browse": "https://fonts.google.com"
}
```

## Where each value comes from

Theme tokens, first match wins:

1. the type's `options.og.theme` (source `type`, locked in the Studio);
2. the template's `theme` (source `template`, locked);
3. the settings for the document's site, then for all sites (source `settings`);
4. the default (source `default`).

The template: the type's row in `typeTemplates`, then its `options.og.template`, then `template`, then `standard`. A page without a document: its `cardPages` row, then `template`, then `standard`. A name is looked up in the code first, then in `cardTemplates`.

Whether a type gets cards (`reason` in `seo_card_templates` and `/cards/info`; `source` says who decided: `private`, `code`, `settings` or `default`):

- `private_type`, `not_a_document_type`: never;
- `on_in_code`, `off_in_code`: the schema's `options.og`;
- `turned_on`, `turned_off`: the `cardTypes` setting;
- `has_url`, `no_url`: by default, a type gets cards when it has a permalink.

The order in which a page takes its share image is in [The share image](../guides/seo.md#the-share-image).

## HTTP routes

All under `/plugins/seo/:projectId`, with `?dataset=` (default: the project's default dataset).

- **`GET …/card/:dataset/:id.jpg?v=&site=&lang=`** (or `.png`): the card. Public for published content of public datasets; a private dataset needs a token (`401`).
  - `site` and `lang` choose the card of another site or language than the document's own. Take the whole URL from `…/cards/info`.
  - The response has `x-separe-card: hit | miss`, an ETag and the project's cache headers.
  - With the current `?v=`: `Cache-Control: public, max-age=31536000, immutable`.
  - `404 seo_no_card` for a type without cards; `404 not_found` for a missing document or one the caller cannot read (a private type's, for anonymous callers).
  - Without a title the card shows the site's name, else the type's title. It never shows the document's id.
  - `503 seo_card_busy` comes with `Retry-After` (seconds).
  - The response carries the cache tags of the document and its type, so a publish or an unpublish purges it at a CDN that purges by tags ([Performance and caching](../self-hosting/performance-and-caching.md)).
- **`GET …/card-page/:dataset/<kind>.jpg?name=&v=&site=&lang=`**: the card of a page without a document. `<kind>` is `start`, `archive` (`name` is the type) or `app` (`name` is the path). Public and cached like the card of a document.
  - `404 seo_no_card` for a page that `cardPages` does not list, `404 not_found` for one no website of the project has.
  - Take the address from the [meta route](../guides/seo/nextjs.md#the-meta-route).
- **`GET …/cards/info?id=&lang=&site=`**: `{ id, type, covered, reason, prefer, template, url, width, height, mimeType, alt, v }`. Public like the card.
  - In a private dataset `covered` is `false` with the reason `private_dataset`, and no `url`: a network could not fetch it.
  - `problem` (`{ code: "unknown_template", template, path, message, hint }`): the type names a template that does not exist, so the card uses another one.
  - `url` carries `&site=` and `&lang=` when the card is for another site or language than the document's own, so the URL serves exactly that card.
  - `lang` must be a language of the project. Any other value is ignored.
- **`GET …/cards/preview?id=&perspective=drafts|published&template=&layout=<JSON>&theme=<JSON>&siteName=&settings=<JSON>&site=&lang=`**: the card as an image, drafts by default, never cached on disk. Needs `content:read`.
  - `page` instead of `id` draws a page without a document (`archive:post`).
  - `template`, `layout`, `theme` and `siteName` try something unsaved. `settings` is `{ project, sites }`, the unsaved options of the Share images page.
  - `picture=none` draws the page as if it had no picture.
  - `json=1` returns the values, sources and locks instead, with `notes`: what the card leaves out or replaces, each `{ path, code, message, hint?, characters? }`. The codes: `no_title`, `emoji_left_out`, `characters_left_out`.
  - A private type's document answers `422 seo_private_type`.
- **`GET …/share?id=&lang=&site=&perspective=drafts|published`**: the picture networks get for a page, its draft by default. Needs `content:read`.
  - `image` (Facebook, LinkedIn) and `x` are `{ url, preview, from, label }` or `null`. `from` is `own` (the page's SEO fields), `card`, `document` or `site`; `preview` is an address the Studio can show.
  - `noPicture` (`{ code, message, hint }`) says that a private dataset names no picture, `problem` what is wrong with the template.
- **`GET …/cards/templates`**: what `seo_card_templates` returns. Needs `content:read`.
- **`POST …/cards/regenerate`** `{ ids?, page?, type?, site?, all?, dryRun? }`: what `seo_card_regenerate` does. Needs `content:publish`.
- **`PUT …/cards/templates/:name`** `{ title?, description?, layout?, revision?, dryRun? }`: saves a template. Needs `admin`. `revision: null` means that it must be new; left out, the last save wins.
- **`DELETE …/cards/templates/:name?revision=&dryRun=`**: deletes one. Needs `admin`.
- **`PUT …/cards/settings`** `{ project?, sites?, base?, dryRun? }`: the one save of the Share images page. Needs `admin`. `base` holds the values the caller started from; a value somebody else changed since answers `409 seo_settings_changed`, and nothing is saved.
- **`POST …/cards/fonts/google`** `{ family, use?, dryRun? }`: what `seo_card_font` does. Needs `admin`. With `use`, the answer also has `configured`:

  ```text
  { family, installed, dataset, files: [{ weight, asset, from }], substituted, note? }
  ```

## MCP tools

The tools are in the toolset `seo`, while Share images is on:

```text
…/mcp?toolsets=core,seo
```

- **`seo_card_templates`** (`content:read`, read-only): `{ type?, detail? }`. The renderer, the templates (a template of the Studio with its `layout` and `revision`) and what uses each (`usedBy`), the pages without a document (`pages`), which types get cards (`covered`, `source` and `reason`), the problems of the settings and of the schema's templates (`issues`), and the cache size.
  - By default each type is a short row: `covered`, `reason`, `source`, `template`.
  - `type` returns one type in full: `fields` (what a field block can show), the expressions that fill the card, the theme and the locked tokens.
  - `detail: true` returns every type in full and the suggested Google Fonts.
- **`seo_card_preview`** (`content:read`, read-only): `{ id | pageKey, perspective?, template?, layout?, theme?, siteName?, site?, lang?, includeImage? }`. The picture, its URL, values and sources, and `notes` on what it leaves out (as `json=1` above).
  - `template`, `layout`, `theme` and `siteName` try something without saving.
  - The picture is an MCP image, so a model that sees images sees it. `includeImage: false` leaves it out.
- **`seo_card_template`** (`admin`, destructive, idempotent): `{ name, title?, description?, layout?, revision?, delete?, dryRun? }`. Saves a template of [blocks](#blocks), or deletes it.
  - The answer has `template` with its new `revision`, `pages` (the live pages whose card changes), `usedBy` and `warnings` (fields a type lacks or keeps private).
  - `delete: true`: the types and pages that used it go back to the default template.
  - The call [waits for a person](permissions.md#always-approval); a dry run runs at once.
- **`seo_card_regenerate`** (`content:publish`): `{ ids | pageKey | type | site | all, dryRun? }`. Gives cards an address they never had. Name one target; `pageKey` also takes a `site`.
  - `ids`: up to 500 documents. `site`: every page of a website. `all: true`: every page of the project.
  - The answer has `pages`, the number of live pages that change. `dryRun` only counts.
  - It needs the publishing right for every type it touches (`403 forbidden` names the others).
  - A caller whose [write scope](permissions.md#write-scope) has a filter names `ids` inside it. Other targets answer `403 seo_document_out_of_scope`.
- **`seo_card_types`** (`admin`, idempotent): `{ types, dryRun? }`. `types` is `{ "<type>": true | false | null }`: cards on, off, or back to the default. The answer has the saved `cardTypes` and every type's `covered`, `source` and `reason`. The other options are the settings pages `templates` and `brand` (`update_plugin_settings`).
- **`seo_card_font`** (`admin`, idempotent, open world): `{ family, use?, dryRun? }`. Downloads a [Google font](#google-fonts). `use: "heading" | "body" | "both"` also saves it as that font for every site. `dryRun` lists the files without downloading.

## Errors

- **`plugin_disabled`** (404): Share images, or the whole SEO plugin, is off in the project.
- **`seo_renderer_missing`** (503): Satori is not installed. Hint: `npm install satori@0.67.1`.
- **`seo_card_busy`** (503): too many cards are being rendered at once. Two render at a time; up to 64 wait, nobody longer than 8 seconds. Try again after `Retry-After` seconds (`details.retryAfter`); a card that was rendered once is served from the cache.
- **`seo_no_card`** (404, on a redraw 422): the document's type gets no card, or `cardPages` does not list the page.
- **`seo_document_out_of_scope`** (403): a redraw names pages outside the caller's [write scope](permissions.md#write-scope), or a whole type, website or project while the scope covers only some documents. Name pages inside it in `ids`.
- **`seo_private_type`** (422): a private type's document has no card, not even a preview; or `seo_card_types` tried to turn a private type on.
- **`seo_type_locked`** (409): `seo_card_types` tried to switch a type whose schema sets `options.og`.
- **`seo_unknown_type`** (404): `seo_card_types` named a type the schema does not have.
- **`seo_unknown_template`** (404): `template=` names no template, or the template to delete was not made in this project.
- **`seo_unknown_site`** (404): the project has no website with this id.
- **`seo_invalid_template`** (422): the layout, the name or a text of a template is wrong. `details` lists each problem with its path.
- **`seo_template_exists`** (409): a new template has the name of an existing one.
- **`seo_template_in_code`** (409): the schema has a template with this name, and the schema wins.
- **`seo_template_changed`** (409): somebody else changed or deleted the template since `revision`. `details.template` is what is stored now.
- **`seo_too_many_templates`** (422): the project has 50 templates.
- **`seo_settings_changed`** (409): somebody else changed the same settings since `base`. `details.changed` names them, `details.settings` holds what is stored now.
- **`seo_card_render_failed`** (422): Satori could not lay out the template. A single style it does not know is left out instead, and `issues` of `seo_card_templates` lists it.
- **`seo_card_empty`** (422): the root element's `$if` is empty for this document.
- **`seo_font_unknown`** (404): Google Fonts has no such family. Check the spelling and capitals on fonts.google.com.
- **`seo_font_unreachable`** (502): the server could not reach `fonts.googleapis.com` or `fonts.gstatic.com`. The hint suggests uploading the TTF files instead.
- **`seo_font_unusable`** (422 or 502): a file is larger than 10 MB, or not a TTF, OTF or WOFF file.
- **`seo_font_weight_unavailable`** (422): the family has no regular-style file the renderer can use.
- **`bad_request`** (400): a missing `id`, an invalid `theme`, unknown settings.

## Rendering and cache

- Satori 0.67.1 lays the card out and draws it as SVG; sharp rasterizes it and encodes JPEG (quality 82) or PNG. A card with a photo is about 30–150 KB.
- Images are read from the media library as the caller, cut to their box, and embedded.
- Emoji and characters no font of the card has are left out. The alt text keeps them.
- The cache key (`v`) is a hash of the template, the size, the format, the values, the image ids with their crop and hotspot, the theme, and the redraws of the page, its type, its website and the project. Files live in `<data dir>/cache/plugins/seo/<projectId>/<v>.jpg`: at most 5,000 per project and 2 GB per server. The least recently used go first; a file's time stamp is renewed at most once a day.
- Previews render before the cards websites ask for, and those before the cards rendered ahead. The projects of a server take turns.
- Publishing renders the cards of the published documents (up to 20 per publish) in the background.
- A card is only ever served to a caller who computed the same `v` from content they may read.
- The disk cache is per server. With several servers, each renders its own copy; a CDN in front absorbs it.
