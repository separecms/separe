---
updated: 2026-12-16
---

# Schema: field types

The field type catalogue with every type's value, settings and rules, then the details of the text, number, date, reference, computed and array types.

The top level of a schema and the index of every key and field type are on the [Schema reference](../schema.md).

**On this page**

- [Field types](#field-types)
- [Field type catalogue](#field-type-catalogue)
- [string and text](#string-and-text)
- [number](#number)
- [boolean, date, datetime](#boolean-date-datetime)
- [url and email](#url-and-email)
- [slug](#slug)
- [reference](#reference)
- [byline](#byline)
- [Inverse](#inverse)
- [rollup](#rollup)
- [formula](#formula)
- [array](#array)
- [Primary item](#primary-item)
- [Profile type](#profile-type)
- [object and named object types](#object-and-named-object-types)

## Field types

Every type is defined once in the field type registry. `GET /v1/field-types` and the MCP tool `get_schema { format: "field-types" }` return the same catalogue, with each type's options schema and an example value. Plugins can add types ([Plugins](../plugin-api/options-and-hooks.md#field-types)).

The types are Sanity's, plus small value types, the article blocks `gallery`, `code` and `table` in the shapes of Sanity's community plugins, Notion's basic blocks `callout`, `divider`, `toggle` and `tableOfContents`, and the layout blocks `columns`, `equation`, `button` and `breadcrumb`. A schema is stored and queried exactly as written.

| Category | Types |
|---|---|
| Basic | `string`, `text`, `number`, `range`, `email`, `url`, `slug`, `color` |
| Choice | `boolean` |
| Content | `image`, `file`, `embed`, `video`, `audio`, `gallery`, `code`, `table`, `databaseView`, `callout`, `divider`, `toggle`, `tableOfContents`, `columns`, `equation`, `button`, `breadcrumb` (array members), `block` |
| Relational | `reference`, `byline`, `link`, `user`, `mention` (inside a `block`), `syncedBlock` (an array member), `rollup` (computed), `inverse` (computed, never written) |
| Date | `date`, `datetime`, `time` |
| Location | `geopoint`, `country` |
| Layout | `object`, `message` |
| Advanced | `array`, `json`, `formula` (computed), an object type name |

## Field type catalogue

For each type: the stored value, the settings with their defaults, and the validation rules. The sections below and [Schema: media, rich text and other field types](media-and-rich-text.md) add examples, what a write accepts, and details.

### Basic types

- **`string`**: stores `"text"`.
  - Settings: `options.list` (values or `{ value, title }`), `options.layout` (`dropdown`, the default, or `radio`), `options.direction` (`horizontal` \| `vertical`, for radio buttons), `placeholder`, `options.prepend` / `append`.
  - Rules: `required`, `min`/`max`/`length` (characters), `regex`, `unique`. A value outside `options.list` fails `not_in_list`.
- **`text`**: stores `"multi-line text"`. Settings: `options.rows` (the editor height), and `list`, `layout` and `direction` as on `string`. Rules: the same as `string`.
- **`number`**: stores `42`.
  - Settings: `options.prepend`, `append`, `step`, `list`.
  - Rules: `required`, `min`/`max` (value), `integer`, `unique`.
- **`range`**: stores `42`.
  - Settings: `options.min` (0), `max` (100), `step` (1), `prepend`, `append`.
  - Rules: `required`. Bounds and step are built in.
- **`email`, `url`**: store `"…"`. Settings: `url` has `options.scheme` and `allowRelative`. Rules: `required`, `regex`.
- **`slug`**: stores `{ "_type": "slug", "current": "hello" }`. Settings: `options.source`, `maxLength` (default 96). Rules: `required`; unique per type unless `unique: false`.
- **`color`**: stores `"#4f46e5"`. Settings: `options.alpha`, `palette` (hex or `{ value, title }`), `paletteOnly`. Rules: `required`.
- **`boolean`**: stores `true`. Settings: `options.layout` (`switch`, the default, or `checkbox`), `onLabel`, `offLabel`. Rules: `required`.

### Content types

- **`image`, `file`**: store asset reference objects.
  - Settings: `options.accept` (an image defaults to `image/*`), `maxSize` (bytes), `hotspot` (images), `points` (images: linked points on the picture, [image points](media-and-rich-text.md#image-points)); `fields`.
  - Rules: `required` (asset present), `maxSize`, `invalid_image_point` and `too_many_image_points` (points).
- **`embed`**: stores the URL and a preview.
  - Settings: `options.providers` (allow-list, preset `social`).
  - Rules: `required`.

  ```text
  { "_type": "embed", "url", "provider"?, "title"?, "text"?,
    "authorName"?, "authorHandle"?, "authorUrl"?, "publishedAt"?,
    "thumbnailUrl"?, "thumbnailWidth"?, "thumbnailHeight"?,
    "postId"?, "html"?, "width"?, "height"?, "fetchedAt"? }
  ```

- **`video`**: stores an uploaded video or an external URL, with poster and tracks ([video](media-and-rich-text.md#video)).
  - Settings: `options.external`, `accept`, `maxSize`; `fields`.
  - Rules: `required` (an asset or a `url`).
- **`audio`**: stores an uploaded audio file with a title, cover image and chapters ([audio](media-and-rich-text.md#audio)).
  - Settings: `options.accept`, `maxSize` (bytes), `maxDuration` (seconds), `cover`; `fields`.
  - Rules: `required` (an asset).
- **`gallery`**: stores images and a display choice.
  - Settings: `options.accept`, `maxSize` (bytes, per image), `hotspot` (a focal point and crop per image; off unless set, on for a gallery added in the type builder); `fields` (extra fields per image).
  - Rules: `required` (at least one image), `min`/`max` (images), `invalid_hotspot_crop` (an image's `hotspot` or `crop`).

  ```text
  { "_type": "gallery",
    "images": [{ "_type": "image", "_key", "asset", "alt"?, "caption"?, "hotspot"?, "crop"? }…],
    "display"?: "grid" | "carousel" }
  ```

- **`code`**: stores a snippet with its language.
  - Settings: `options.languages`, `language` (the default language), `withFilename` ([The code field](media-and-rich-text.md#the-code-field)).
  - Rules: `required` (non-empty code), `not_in_list` (language), `code_line_out_of_range` (warning).

  ```text
  { "_type": "code", "code", "language"?, "filename"?, "highlightedLines"? }
  ```

- **`table`**: stores rows of cells. No settings.
  - Rules: `required` (a non-empty cell). Uneven rows warn `table_uneven_rows`.

  ```text
  { "_type": "table", "rows": [{ "_type": "tableRow", "_key", "cells": ["…"] }], "caption"?, "headerRow"? }
  ```

- **`databaseView`**: a linked view of another database, as a block of rich text ([Linked views](../../guides/notion-style-pages/database-views.md#linked-views)). No settings.
  - Schema: an array member next to a `block` member, without a `name`. Never inline in a `block` member's `of`.

    ```json
    { "name": "body", "type": "array", "of": [{ "type": "block" }, { "type": "databaseView" }] }
    ```

  - Stored value:

    ```text
    { "_type": "databaseView", "_key",
      "view": "<saved view id or default.<type>.table>",
      "filter"?: [ … ], "sort"?: [ … ], "filterMode"?: "replace" }
    ```

  - `filter`, `sort` and `filterMode` are the block's own ([This page](../../guides/notion-style-pages/database-views.md#this-page-and-the-blocks-own-filters)):
    - `filter`: up to 20 filters in the shapes of a view's filters, with text values up to 1,000 characters. `"@page"` is the page the block sits in.
    - `sort`: up to 5 `{ field, dir }`. It replaces the view's sort.
    - `filterMode`: `"and"` (the default: the filters add to the view's) or `"replace"`.
    - Empty lists and `"and"` are not stored.
  - Rules:
    - `required`: a view id;
    - `type_mismatch`: not a view id, or a wrong shape of `filter`, `sort` or `filterMode`;
    - `view_unavailable`: a default view of a private or unknown type, or a personal view;
    - `view_missing` (warning): no such view in the dataset;
    - `unknown_field` (warning): a key other than `view`, `filter`, `sort` and `filterMode`.
  - The Studio shows the view's rows in its layout, read with the reader's own access. Websites do not render it: anonymous and public reads get the document without these blocks.

- **`callout`**: a highlighted note in rich text. No settings.
  - Schema: an array member next to a `block` member, without a `name`. A schema object type named `callout` takes the name's place: the member is that object.
  - Stored value (plain text; line breaks are kept; `tone` is `info` when left out):

    ```text
    { "_type": "callout", "_key", "tone"?: "info" | "note" | "success" | "warning", "text" }
    ```

  - Rules: `required` (text), `not_in_list` (tone), `type_mismatch` (text), `unknown_field` (warning).
  - Markdown: a GitHub alert.

    ```markdown
    > [!WARNING]
    > Bring an ID to the front desk.
    ```

- **`divider`**: a break between sections of rich text. No settings.
  - Stored value (a line when `style` is left out):

    ```text
    { "_type": "divider", "_key", "style"?: "line" | "dots" | "space" }
    ```

  - Rules: `not_in_list` (style), `unknown_field` (warning).
  - Markdown: `---` is a line, `* * *` dots, `___` space.
- **`toggle`**: a collapsible section (Notion's toggle list).
  - Settings: `of`, the members its body holds. Without `of`, the body holds what the rich text around it holds, without toggles and tables of contents.
  - Stored value (`body` is Portable Text; a Markdown string is converted on write):

    ```text
    { "_type": "toggle", "_key", "title", "body"?: [ …blocks ] }
    ```

  - Rules: `required` (a title or a body), `type_mismatch` (title, body), the body's own rules, `unknown_field` (warning).
  - Markdown: an HTML `details` element.

    ```markdown
    <details><summary>Where to park</summary>

    Level -2, any free spot.

    </details>
    ```

- **`tableOfContents`**: where the headings of the rich text are listed. It stores nothing else and has no settings.
  - Stored value: `{ "_type": "tableOfContents", "_key" }`.
  - The Studio and `toHTML` of `separe/portable-text` list the headings (`h1` to `h4`) of the same field and link to them; `toHTML` gives each heading its `_key` as `id`.
  - Markdown: a line `[TOC]`.
- **`columns`**: two to four columns side by side, each holding rich text. They stack on narrow screens.
  - Settings: `of`, the members a column holds. Without `of`, a column holds what the rich text around it holds, without columns and tables of contents.
  - Stored value (each `body` is Portable Text; a Markdown string is converted on write):

    ```text
    { "_type": "columns", "_key", "columns": [ { "_type": "column", "_key", "body"?: [ …blocks ] }, … ] }
    ```

  - Rules: `min` and `max` (two to four columns), `type_mismatch` (columns, a column), each body's own rules (a column holds no columns: `unknown_member_type`), `unknown_field` (warning).
  - Markdown: HTML blocks with Markdown inside.

    ```markdown
    <div class="columns">
    <div class="column">

    ### Draft

    Saved at once.

    </div>
    <div class="column">

    ### Published

    What the website shows.

    </div>
    </div>
    ```

- **`equation`**: a block equation in TeX. No settings.
  - Stored value (the source without `$$`; on write, `$$ … $$` and `\[ … \]` around it are taken off):

    ```text
    { "_type": "equation", "_key", "latex": "E = mc^2" }
    ```

  - Rules: `type_mismatch`, `max` (10,000 characters), `unknown_field` (warning). An empty equation renders nothing.
  - Markdown: the source between two `$$` lines, or `$$ E = mc^2 $$` on one line.
  - The Studio renders it (KaTeX). `toHTML` writes the source for the website to render ([Equations](../../guides/frontend-integration.md#equations)).
- **`button`**: a call to action. No settings.
  - Stored value (`link` is a [`link`](media-and-rich-text.md#link) value; `style` is `primary` when left out):

    ```text
    { "_type": "button", "_key", "label": "Get started", "link": { "_type": "link", "kind": "external", "href": "https://…" }, "style"?: "secondary" | "outline" }
    ```

  - Rules: `type_mismatch` (label), `not_in_list` (style), the link's own rules, `unknown_field` (warning). A button without a label or a URL renders nothing.
  - Markdown: a line `[button: Label](https://…)`, `[button secondary: Label](…)` or `[button outline: Label](…)`. The target `doc:<id>` links a document.
- **`breadcrumb`**: the page's place in its page tree (a type with `tree`). It stores nothing else and has no settings.
  - Stored value: `{ "_type": "breadcrumb", "_key" }`.
  - The query projects the trail: `_type == "breadcrumb" => { "trail": separe::ancestors(^._id){ title, "href": separe::url(_id, $lang) }, "current": ^.title }`.
  - Markdown: a line `[breadcrumb]`.
- **`block`**: stores a Portable Text block (array member only).
  - Settings: `options.styles`, `lists`, `links`; `of` (inline members such as `mention`). No rules.
  - `options.lists` defaults to `["bullet", "number", "todo"]`. A to-do item is a list item with `checked`:

    ```text
    { "_type": "block", "_key", "style": "normal", "listItem": "todo", "level": 1, "checked": true,
      "children": [{ "_type": "span", "_key", "text": "Book the room", "marks": [] }] }
    ```

  - Markdown: `- [ ] text` and `- [x] text`. A `checked` on another list kind warns `unknown_field`.
  - A **toggle heading** is a heading with `toggle: true`. It folds the blocks after it, up to the next heading of the same or a higher level. The text stays flat, so a reader without the feature still gets a heading and its paragraphs.

    ```text
    { "_type": "block", "_key", "style": "h2", "toggle": true, "children": [ … ] }
    ```

  - `toggle` that is not a boolean is `type_mismatch`; on a block that is not a heading it is dropped (warning `unknown_field`).
  - Markdown: a `details` element whose summary is the heading.

    ```markdown
    <details>
    <summary><h2>Sections that fold</h2></summary>

    The section's text.

    </details>
    ```

### Relational types

- **`reference`**: stores `{ "_type": "reference", "_ref": "id" }`.
  - Settings: `to`, `weak`, `options.filter`. For a taxonomy also `options.leafOnly` and `options.allowCreate`.
  - Rules: `required`.
- **`byline`**: stores people with roles, in display order ([byline](#byline)).
  - Settings: `to` (the people's document types), `weak`, `options.roles` (roles besides `author`, `photos`, `editing` and `contributor`).
  - Rules: `required` (at least one person, and at least one author), `min`/`max` (credits). A person twice in one role fails `byline_duplicate`, a role the field does not have fails `not_in_list`.

  ```text
  [{ "_type": "bylineCredit", "_key",
     "person": { "_type": "reference", "_ref": "id" }, "role": "author" }]
  ```

- **`link`**: stores a link of one kind.
  - Settings: `options.kinds` (default: all six), `options.text` (`optional`, the default, `required` or `none`), `to` (internal targets), `weak` (internal and file links never block unpublishing or deleting their target; [link](media-and-rich-text.md#link)).
  - Rules: `required`.

  ```text
  { "_type": "link", "kind", "reference"?, "href"?, "text"?, "newTab"?, "anchor"? }
  ```

- **`user`**: stores `{ "_type": "userRef", "id" }`, or an array with `multiple`. Settings: `multiple`, `min` / `max` (members, with `multiple`), `options.roles`. Rules: `required`.
- **`mention`**: an inline member of a `block` (`of`). Stores `{ "_type": "mention", "_ref": "id", "_weak": true, "block"? }`, or with `people: true` a person: `{ "_type": "mention", "user": "<user id>" }`.
  - Settings: `to`, `people`, `options.filter`. See [Mentions and internal links](media-and-rich-text.md#mentions-and-internal-links).
  - Rules: `reference_type` (a target of another type), `reference_missing` and `block_missing` (warnings).
- **`syncedBlock`**: shows the rich-text body of another document (array member only, next to a `block` member). Stores a weak reference ([Synced blocks](media-and-rich-text.md#synced-blocks)). Settings: `to`. Rules: `reference_missing` (warning), `synced_block_cycle`.
- **`inverse`**: stores nothing. The resolved schema adds it to the target types of a reference field with [`inverse`](#inverse). You never write this type yourself.
- **`rollup`**: stores nothing. A calculation over the documents of a relation, computed when read ([rollup](#rollup)).
  - Settings: `options.relation`, `calc`, `property`, `where`.
  - No rules.

### Date types

- **`date`**: stores `"2026-11-06"`. Settings: `options.min`, `max`, `displayFormat`. Rules: `required`, `min`/`max`.
- **`datetime`**: stores `"2026-11-06T10:00:00.000Z"`. Settings: `options.min`, `max`, `displayFormat`, `timeStep`. Rules: `required`, `min`/`max`.
- Both refuse a day the calendar does not have, such as `"2026-02-30"`, with `invalid_date`. The value is kept as written; it is never moved to another day.
- **`time`**: stores `"09:30"` (`"09:30:00"` with seconds). Settings: `options.seconds`, `step` (minutes), `min`, `max`. Rules: `required`, `min`/`max`.

### Location types

- **`geopoint`**: stores `{ "_type": "geopoint", "lat", "lng", "alt"?, "address"?, "zoom"? }`, or GeoJSON with `options.geometry`.
  - Settings: `options.geometry` (default `point`), `bounds`, `search`, `defaultCenter`, `defaultZoom` (0 to 22).
  - Rules: `required`.
- **`country`**: stores `"SK"`, the ISO 3166-1 alpha-2 code in upper case ([country](media-and-rich-text.md#country)).
  - Settings: `options.countries` (allow-list), `exclude`, `priority` (shown first).
  - Rules: `required`, `unique`. Unknown codes fail `invalid_country`, codes the field does not allow fail `country_not_allowed`.

### Layout types

- **`object`**: stores `{ ... }`.
  - Settings: `fields`, `fieldsets`, `options.layout` (`block`, the default, `row` or `table`), `collapsible`, `collapsed`, `columns` (1 to 4).
  - Rules: `required`.
- **`message`**: stores no value. Settings: `description` (Markdown), `options.tone` (`info`, the default, `warning` or `success`). No rules.

### Advanced types

- **`array`**: stores `[...]`.
  - Settings: `of`, and these options:
    - `options.list`: for an array of strings, predefined values shown as checkboxes;
    - `options.layout`: `tags` for strings, `grid` for images, `list`;
    - `options.visibility`: page builder section controls;
    - `options.insertMenu`: the Studio's insert menu.
  - Rules: `required`, `min`/`max`/`length` (items), `unique` (object items are compared without `_key`). Arrays of references are unique by default ([references](#reference)). With `options.list`, items outside it fail `not_in_list`.
- **`json`**: stores any JSON value. No settings. Rules: `required`.
- **`formula`**: stores nothing. A GROQ-lite expression over the document's own fields, computed when read ([formula](#formula)). Settings: `options.expression`, `returns`. No rules.
- **An object type name**: stores `{ "_type": "<name>", ... }`. Rules: `required`, plus the object type's own rules.

Common shapes, the Sanity way:

- **A dropdown or radio buttons**: `string` with `options.list` (and `options.layout: "radio"`)
- **Checkboxes (several fixed values)**: `array` of `string` with `options.list`
- **Tags**: `array` of `string` with `options.layout: "tags"`
- **Rich text**: `array` of `block` (plus image or object members for embeds)
- **An image gallery**: `gallery`, or Sanity's `array` of `image` with `options.layout: "grid"`.
- **Code snippets or tables in an article**: `code` and `table` as members of the Portable Text array. See [Article blocks](../../guides/content-modeling/rich-text.md#article-blocks).
- **Several references**: `array` of `reference`
- **Several countries**: `array` of `country`. The Studio shows a multi-select with chips.
- **A repeating group of fields**: `array` of an inline `object` (give it a `name`)
- **A page builder**: `array` of named object types; see [Page builder](../../guides/page-builder.md)
- **Terms of a taxonomy**: `reference` (or `array` of `reference`) to a document type with `taxonomy`. See [Taxonomies](../../guides/taxonomies.md).

**System fields** on every document: `_id`, `_type`, `_rev`, `_createdAt`, `_updatedAt`. The server owns them and ignores client values. Depending on the type there are also:

- `_sites` (site-scoped types) and `_lang` / `_translationOf` (document-level i18n). Clients set them, and the validator checks them.
- `_syncUnlinked` (translations of `translationSync` types): the fields that do not follow the source.
- `_visibility` (types with `perDocumentVisibility`): `"public"` or `"private"`; absent means the type's default, or in a page tree what the parent pages say. A new document may set it; afterwards only the visibility action changes it. See [Private documents](../../guides/access-control/private-content.md#private-documents).
- `_inheritedVisibility` (page trees with `perDocumentVisibility`): what a page without its own `_visibility` inherits from the nearest parent page that has one. The server keeps it; writes cannot set it. See [Inheritance in page trees](../../guides/access-control/private-content.md#inheritance-in-page-trees).
- `_ai` (any document an AI agent wrote or changed): `{ generated, writtenAt, reviewedAt?, review? }`. The server keeps it; writes cannot set it. See [The AI stamp](../../guides/ai-disclosure.md#the-ai-stamp).

## string and text

```json
{ "name": "tone", "type": "string",
  "options": { "list": [{ "title": "Info", "value": "info" }, "warning"], "layout": "radio" },
  "validation": { "required": true } }
```

On write, a list title is accepted for its value (`"Info"` → `"info"`).

## number

```json
{ "name": "rating", "type": "number", "validation": { "min": 1, "max": 5, "integer": true } }
```

## boolean, date, datetime

```json
{ "name": "featured", "type": "boolean", "initialValue": false }
{ "name": "eventDate", "type": "date", "validation": { "min": "2026-01-01" } }
{ "name": "publishedAt", "type": "datetime", "validation": { "required": true } }
```

Datetimes are normalized to UTC with a `Z` suffix on write. A value without a time zone (`2026-11-06 10:00`) is read in the server's time zone, and the write returns a `datetime_without_zone` warning for it ([Validation codes](../validation-codes.md#warning-codes)): send `Z` or an offset.

`options.displayFormat` changes how the Studio shows a date or datetime: next to the input, and in summaries such as array item rows. The stored value stays ISO. Datetimes are shown in the editor's time zone.

```json
{ "name": "eventDate", "type": "date", "options": { "displayFormat": "EEE d MMM yyyy" } }
{ "name": "startsAt", "type": "datetime", "options": { "displayFormat": "d. M. yyyy HH:mm" } }
```

| Token | Meaning | Example |
|---|---|---|
| `yyyy`, `yy` | year | `2026`, `26` |
| `MMMM`, `MMM`, `MM`, `M` | month name, short name, 2 digits, number | `December`, `Dec`, `12`, `12` |
| `dd`, `d` | day of month | `03`, `3` |
| `EEEE`, `EEE` | weekday, short weekday | `Thursday`, `Thu` |
| `HH`, `H`, `hh`, `h` | hour (24 h, 12 h) | `08`, `8` |
| `mm`, `m`, `ss`, `s` | minutes, seconds | `05`, `5` |
| `a` | AM/PM | `AM` |
| `'text'` | literal text (`''` for a quote) | `'at'` |

Month and weekday names follow the browser's language. PHP formats from ACF exports (`d/m/Y g:i a`) are converted on import, and still recognised when stored as written.

## url and email

```json
{ "name": "href", "type": "url", "options": { "allowRelative": true } }
{ "name": "website", "type": "url", "options": { "scheme": ["https"] } }
{ "name": "contactEmail", "type": "email" }
```

The default allowed schemes are `http`, `https`, `mailto` and `tel`. `allowRelative` accepts values starting with `/`.

## slug

```json
{ "name": "slug", "type": "slug",
  "options": { "source": "title", "maxLength": 96 },
  "validation": { "required": true } }
```

- When a document is created with the create action (Studio, REST, MCP) and the slug is empty, it is generated from `source`, in the Studio as you type and on the server. For a localized source, the default-locale value is used.
  - Letters and digits of every script stay, lowercased and NFC-normalized: `Привет, мир!` gives `привет-мир`, `Ελληνικά νέα` gives `ελληνικά-νέα`.
  - Latin letters lose their accents: `Žluťoučký kůň` gives `zlutoucky-kun`. Latin letters without an ASCII form (`ß`, `ø`, `đ`) become `-`.
  - Runs of any other characters become one `-`, and the slug is cut to `maxLength`.
- A plain string is accepted on write: `"slug": "hello-world"` is stored as `{ "_type": "slug", "current": "hello-world" }`.
- Slugs may contain letters of any script (`hello`, `čerešňa`, `добрый-день`, `καλημέρα`), digits, `-`, `_` and `/`. Each part between `-`, `_` and `/` starts with a letter or digit, so spaces, punctuation and a leading or trailing `-` are refused (`regex`, with a hint).
- Slugs are stored NFC-normalized: a letter typed as a base letter plus an accent is the same slug as the composed letter. In a URL, a slug outside ASCII is percent-encoded (`/blog/%D0%B4%D0%BE…`); the resolver finds the document from the encoded and the decoded form.
- Slugs are unique per type and dataset. Turn uniqueness off with `"validation": { "unique": false }`.

## reference

```json
{ "name": "author", "type": "reference", "to": [{ "type": "author" }],
  "validation": { "required": true } }
{ "name": "related", "type": "array", "of": [
  { "type": "reference", "to": [{ "type": "post" }, { "type": "page" }], "weak": true }
] }
```

- `_ref` always holds a **published** id, never `drafts.<id>`. A plain string is accepted on write and wrapped.
- When a published document holds a strong reference, the target must be published. Unpublishing or deleting a target that published documents reference fails with `409 reference_integrity`.
- `options.filter` is a GROQ-lite condition added to the Studio's picker query, as `*[_type in $types && (<filter>)]`. `options.filterParams` supplies its parameters.
- A reference to a [taxonomy](../../guides/taxonomies.md) (a document type with `taxonomy`) accepts a term id, slug or code on write.
  - `options.leafOnly` (hierarchical taxonomies) allows only terms without children.
  - `options.allowCreate` lets editors create a missing term from the picker.
- Several references: an `array` of `reference` members. Plain ids are accepted on write.
  - Each document is listed **once**. A repeat fails with `duplicate_reference` on the second item.
  - To allow repeats (a playlist that plays a track twice), set `"validation": { "unique": false }` on the array.
  - An item without `_ref` fails with `empty_item`.
  - One item can be the [primary item](#primary-item).
- `inverse` shows the relation on the target types too ([Inverse](#inverse)).

## byline

Who wrote a document, took its photos or edited it: an ordered list of people, each with a role. The first `author` is the lead author.

```json
{ "name": "byline", "type": "byline", "to": [{ "type": "author" }],
  "validation": { "required": true } }
{ "name": "credits", "type": "byline", "to": [{ "type": "author" }],
  "options": { "roles": [
    "interviews", { "title": "Additional reporting", "value": "reporting" }
  ] } }
```

The stored value:

```json
[
  { "_type": "bylineCredit", "_key": "k1", "role": "author",
    "person": { "_type": "reference", "_ref": "mira-novak" } },
  { "_type": "bylineCredit", "_key": "k2", "role": "photos",
    "person": { "_type": "reference", "_ref": "sam-okafor" } }
]
```

Roles:

- Built in: `author` (the default), `photos`, `editing` and `contributor`.
- `options.roles` adds more: a value (`"interviews"`) or `{ title, value }`. A value is a short camelCase word.

Writes accept the natural shape and fill in the rest (`_type`, `_key`, the reference object):

- A list of ids: every person is an author. `["mira-novak", "lena-brandt"]`
- `[{ "person": "<id>", "role": "photos" }]`. A role may be written by its title (`"Photos"`).
- One id, or one reference object: a byline of one author.

Validation:

- Each person once per role: a repeat fails `byline_duplicate`. One person may hold two roles.
- A credit without a person fails `byline_person_missing`.
- A role the field does not have fails `not_in_list`; the hint lists the roles.
- A person that does not exist is `reference_missing`, as for any [reference](#reference).
- With `required`, an empty byline is `required` and a byline without an `author` credit is `byline_no_author`.

Which field is the type's byline, and what reads it (SEO, GEO, feeds, author archives, the Studio's lists): [`options.byline`](types.md#type-options) and [Authors and bylines](../../guides/content-modeling/fields.md#authors-and-bylines).

An author's documents, newest first. `references()` narrows the documents with the reverse-reference index; the role is checked after it:

```groq
*[_type == "post" && references($id)
  && $id in byline[role == "author"].person._ref] | order(publishedAt desc)
```

Every credit in a projection:

```groq
*[_type == "post"][0]{ title, "byline": byline[]{ role, "person": person->{ name } } }
```

Move a single `author` reference into a byline: add the byline field, then copy each document's reference with a patch (an agent does it with `query` and `edit_document`):

```groq
*[_type == "post" && defined(author) && !defined(byline)]{
  _id, "byline": [{ "person": author._ref, "role": "author" }]
}
```

Send each result as `{ "set": { "byline": <byline> }, "unset": ["author"] }`, then remove the `author` field from the schema.

`inverse` works on a byline too: the people's type lists every document that credits them, in any role ([Inverse](#inverse)). `get_schema` marks the type `[byline: <field>]`, and the field type catalogue (`get_schema { format: "field-types" }`) has the value shape.

## Inverse

`inverse` on a reference field makes the relation two-way. Each target type gets a computed field that lists the documents pointing at it:

```json
{ "name": "author", "type": "reference", "to": [{ "type": "author" }],
  "inverse": { "name": "posts", "title": "Posts" } }
{ "name": "related", "type": "array",
  "of": [{ "type": "reference", "to": [{ "type": "handbook" }] }],
  "inverse": { "name": "relatedFrom", "title": "Related from" } }
```

The keys:

- **`name`**: the field name on the target types.
- **`title`**: its label. Default: the name in words.

The [resolved schema](types.md#the-resolved-schema) adds the field to each target type, after its own fields:

```json
{ "name": "posts", "title": "Posts", "type": "inverse", "readOnly": true,
  "from": { "type": "post", "path": "author" },
  "groq": "*[_type == \"post\" && author._ref == ^._id]" }
```

- **`from`**: the type and the field that hold the references. `multiple: true` for an array of references. A [byline](#byline) also has `via: "person"`, and its `groq` reads `^._id in byline[].person._ref`.
- **`groq`**: the expression that lists the documents, for a projection of the target (`^` is the target document).

How it behaves:

- **Nothing is stored.** The field has no value in the document. A value written to it is dropped.
- It is read with the reader's own access: private types, private documents and read scopes apply as for any query.
- GROQ never expands it by itself. A website projects the `groq` expression:

  ```groq
  "posts": *[_type == "post" && author._ref == ^._id]{ title }
  ```

- The Studio shows it as a read-only field, or as a property on a Notion-style page. Saved views take it as a column, with the filters `defined`, `!defined` and `in`, sorted by the number of documents.
- `get_document { format: "text" }` lists it in `properties` with `kind: "inverse"`. `get_schema` writes `posts:←post.author (inverse, computed)`.
- Typegen writes a separate interface, `AuthorInverse { posts: Post[] }`. The stored document type does not have the field.
- A type can relate to itself: `blockedBy` with `inverse: { "name": "blocking" }`.

Meta-validation (`invalid_schema`, path `types[i].fields[j].inverse`):

- Only on a top-level `reference` field, a top-level array whose members are all references, or a top-level `byline` field, of a document type.
- Not on a localized field.
- `name` is a field name that no field of the target uses: not its own, not a built-in one (`parent`, `icon`, `featuredImage`…), not another inverse.
- A target may not be a form submission type.
- A field of type `inverse` cannot be written in a schema. Declare `inverse` on the reference field.

Schema changes: `inverse_added`, `inverse_removed` and `inverse_renamed`, never breaking.

## rollup

A computed field: a calculation over the documents of a relation. It stores nothing.

```json
{ "name": "openTasks", "type": "rollup", "title": "Open tasks",
  "options": { "relation": "tasks", "calc": "count", "where": "status != \"done\"" } }
{ "name": "points", "type": "rollup",
  "options": { "relation": "tasks", "property": "points", "calc": "sum" } }
```

The options (on the field itself works too):

- **`relation`** (required): a top-level `reference` field, an array of references, or an [inverse](#inverse) field of the same type.
- **`calc`** (required): `count`, `count_values`, `sum`, `avg`, `min`, `max`, `earliest`, `latest`, `percent_checked`, `percent_empty` or `show_original`.
- **`property`**: a top-level field of the related type, or `_id`, `_createdAt`, `_updatedAt`. Every calc but `count` needs one.
- **`where`**: a GROQ-lite condition on each related document (`@`), with `^` for this document. No parameters. At most 500 characters.

What each calc needs and gives:

- `count`: no property. A number.
- `count_values`, `percent_empty`: any property. A number (how many have a value; the share without one, 0–100).
- `sum`, `avg`, `min`, `max`: a number property. A number.
- `earliest`, `latest`: a `date` or `datetime` property. A date.
- `percent_checked`: a `boolean` property. A number, 0–100, one decimal.
- `show_original`: any property. A list of the values (at most 100; array values are flattened).

The [resolved schema](types.md#the-resolved-schema) adds `readOnly: true`, `returns` (`number`, `date` or `list`) and `groq`, the compiled expression for a projection of the document:

```json
{ "name": "openTasks", "type": "rollup", "readOnly": true, "returns": "number",
  "options": { "relation": "tasks", "calc": "count", "where": "status != \"done\"" },
  "groq": "(count(*[_type == \"task\" && page._ref == ^._id && … && (status != \"done\")]))" }
```

How it behaves:

- **Nothing is stored.** A value written to the field is dropped.
- It counts only what the reader may read: the expression runs inside the reader's own query. Private types, read scopes, private documents and the dataset apply. Templates (`_template`) never count.
- GROQ never adds it by itself. A website projects the `groq`.
- Views take it as a column, filter and sort it by `returns` (a list: `defined` and `!defined` only). `get_document { format: "text" }` lists it with `kind: "rollup"`, its `value` and `returns`. `get_schema` writes `openTasks:rollup(count tasks where status != "done") → number, computed`.
- Typegen writes `readonly openTasks?: number | null` on the document type.

## formula

A computed field: a GROQ-lite expression over the document's own fields. It stores nothing.

```json
{ "name": "overdue", "type": "formula", "title": "Overdue",
  "options": { "expression": "openTasks > 0 && due < now()", "returns": "boolean" } }
```

The options:

- **`expression`** (required): GROQ-lite with the document as `@`, at most 2,000 characters. It may name the type's fields, its rollups, other formulas and inverse fields.
- **`returns`** (required): `string`, `number`, `boolean` or `date`.

- The resolved schema adds `readOnly: true`, `returns` and `groq`.
- Rollups, formulas and inverse fields the expression names are bound once each in projections of the document. So `groq` stands alone, and it grows with what it reads, not with how often it names it ([Named formulas](../../guides/notion-style-pages/connected-pages.md#named-formulas)).
- `now()` in an expression or a `where` compiles to `separe::now()`, the current time in the project's time zone.
- Not allowed in an expression: parameters (`$name`), `identity()`, `*[...]` (use a rollup), `delta::` functions and unknown functions.
- Everything else is as for a [rollup](#rollup): nothing stored, read as the reader, shown in views and `get_document { format: "text" }` (`kind: "formula"`), typed `readonly overdue?: boolean | null`.

Meta-validation of rollups and formulas (`invalid_schema`). Each problem has its `path`, a stable `code` and a `hint`:

- `rollup_unknown_relation`, `rollup_unknown_property`, `rollup_calc_mismatch`, `rollup_of_rollup` (the property is a rollup, formula or inverse field), `rollup_where_invalid`;
- `formula_parse_error`, `formula_unknown_field`, `formula_cycle`, `formula_returns_mismatch`;
- `computed_in_scope`: a computed field named inside a filter, a projection, after `->` or through `^`, where it is not computed;
- `computed_too_large`: the compiled expression would be longer than 4,000 characters (a formula holds what it reads, each once);
- `computed_field_invalid`: not a top-level field of a document type, `localized`, `validation` or `initialValue`, an unknown option, a bad `returns`.

Schema changes: to or from `rollup` or `formula` is `field_type_changed`, never breaking; a changed option is `field_settings_changed`.

## array

```json
{ "name": "tags", "type": "array", "of": [{ "type": "string" }],
  "options": { "layout": "tags" }, "validation": { "unique": true, "max": 10 } }
```

- Items of object-like members carry `_type` and `_key`. The server assigns a missing `_key` (8 base62 characters) on every write.
- An array holds either primitives or objects, never both. The primitive types are `string`, `text`, `number`, `range`, `boolean`, `url`, `email`, `color`, `date`, `datetime`, `time` and `country`.
- Arrays of arrays are not supported. Wrap the inner array in an object.
- `user`, `message` and `mention` are not array members. Several people are a `user` field with `multiple`.
- `options.list` on an array of strings: a comma-separated string (`"kids, adults"`) and list titles are accepted on write.
- `options.layout: "grid"` on an array of `image` shows a grid with multi-upload. A list of asset ids is accepted on write.
- `options.primary` on an array of references marks one item as primary. See [Primary item](#primary-item).
- `options.insertMenu` (Sanity's) arranges the Studio's **+ Insert** menu of a rich-text field:
  - `groups`: tabs, each `{ name, title?, of: [member type names] }`. A type may sit in several.
  - `views`: `[{ "name": "list" }, { "name": "grid" }]`, and the first is the default. The grid shows each member's `preview.image`, or a Studio plugin's picture, else a large icon.
  - `filter`: `true`, `false` or `"auto"` (the default: a filter box above five items).
  - `showIcons`: default `true`.
  - Meta-validation checks the keys, and that `of` names members of the array.
  - Function-valued options, such as Sanity's `views[].previewImageUrl`, are ignored, and dropped when a `separe.config` schema is pushed. Give the member a `preview.image` instead.

```json
{ "name": "body", "type": "array",
  "of": [
    { "type": "block" }, { "type": "image", "name": "inlineImage" },
    { "type": "youtube" }, { "type": "callout" }
  ],
  "options": { "insertMenu": {
    "filter": "auto",
    "views": [{ "name": "list" }, { "name": "grid" }],
    "groups": [
      { "name": "media", "title": "Media", "of": ["inlineImage", "youtube"] },
      { "name": "notes", "title": "Notes", "of": ["callout"] }
    ]
  } } }
```

More arrays: checkboxes, an image grid and a repeating group:

```json
{ "name": "audience", "type": "array", "of": [{ "type": "string" }],
  "options": { "list": [{ "value": "kids", "title": "Kids" }, "adults"] } }
{ "name": "photos", "type": "array",
  "of": [{ "type": "image", "fields": [{ "name": "caption", "type": "string" }] }],
  "options": { "layout": "grid" }, "validation": { "max": 12 } }
{ "name": "faq", "type": "array", "of": [
  { "type": "object", "name": "faqItem", "fields": [
    { "name": "question", "type": "string" }, { "name": "answer", "type": "text" }
  ] }
] }
```

## Primary item

`options.primary` on an array of references lets editors mark one item as primary: a post is in *News* and *Guides*, and *Guides* is the one its breadcrumbs and URL use.

```ts
defineField({
  name: 'categories', type: 'array',
  of: [{ type: 'reference', to: [{ type: 'category' }] }],
  options: { primary: true },
})
```

The option adds a built-in reference field next to the array. Its name is `primary` plus the singular of the array's name:

- `categories` → `primaryCategory`
- `tags` → `primaryTag`
- `brands` → `primaryBrand`

The two forms:

- **`true`**: the built-in field with its default name and the title "Primary category".
- **`{ title?, field? }`**:
  - `title` is the label, for example `"Main category"`.
  - `field` names the built-in field, for example `"mainCategory"`.

Where it can be used:

- A top-level array of a document type, not inside objects or array items.
- Every member is a `reference`. The built-in field accepts any type the members accept.
- Not on a `localized` array.
- The built-in field's name must be free. Meta-validation names the clash.

How the value behaves:

- **Default**: a write that leaves the primary out sets it to the first item. An empty list clears it.
- **Validation**: the primary must be one of the items. Otherwise the write gets `primary_not_in_list`, with the items in the hint.
- **Studio**: each row has a star, also in the term picker of a [taxonomy](../../guides/taxonomies.md) and the page picker of a [page tree](../../guides/knowledge-base.md#linking-to-pages). Removing the primary row moves the star to the first remaining row. Reordering keeps it.
- **Agents**: set it like any reference. Plain ids are accepted.

  ```json
  { "categories": ["news", "guides"], "primaryCategory": "guides" }
  ```

Read it like any reference:

```groq
*[_type == "post"]{ title, "section": primaryCategory->title, "categories": categories[]->title }
```

Where it is used:

- **SEO plugin**: the post's `article:section`, the Article's `articleSection` and the breadcrumb trail (home › category › post). See [Breadcrumbs and the article section](../../guides/seo/structured-data.md#breadcrumbs-and-the-article-section).
- **Permalinks**: `{category}` in a pattern is the primary item's slug, such as `/{category}/{slug}`. See [Permalinks](../../guides/urls-and-routing.md#3-permalinks).
- **Typegen**: the built-in field is an ordinary optional reference, such as `primaryCategory?: Reference<"category">`.
- **Agents**: `get_schema`, the MCP instructions and `llms.txt` describe the field.

Turning it off keeps the stored values. The built-in field becomes `unknown_field` data, as when you remove any field.

## Profile type

One object type per schema can hold the project's custom profile fields ([User profiles](../../guides/profiles.md#custom-fields), the `profiles` module):

```json
{ "name": "teamProfile", "type": "object", "profile": true, "title": "Team profile", "fields": [
  { "name": "tagline", "type": "string", "localized": true, "audience": "public" },
  { "name": "expertise", "type": "array", "of": [{ "type": "string" }], "audience": "public" },
  { "name": "workingHours", "type": "string" },
  { "name": "phone", "type": "string", "audience": "private" }
] }
```

- People fill the fields in on their profile. Values are stored with the person, per project, not in a dataset.
- Every field type, validation rule, condition and `localized` works as in a document.
- `audience` says who reads a value: `public` (websites, where the profile is public), `members` (people signed in to the Studio; the default) or `private` (the person and administrators).
- Meta-validation: `profile` must be `true`, on an object type, on one type only. `audience` is only allowed on the top-level fields of that type.
- While the module is off the type is an ordinary object type and its values are not readable.

## object and named object types

```json
{ "name": "seo", "type": "object", "options": { "collapsed": true }, "fields": [
  { "name": "metaTitle", "type": "string", "validation": { "max": 60, "level": "warning" } },
  { "name": "metaDescription", "type": "text", "validation": { "max": 160, "level": "warning" } }
] }
```

Define a shape once at the top level, and use it in any type. Named object values are stored with `"_type": "seo"`.

```json
{ "name": "seo", "type": "object", "fields": [...] }
{ "name": "seo", "type": "seo" }
```

Editor options (none change the stored value):

- `options.layout`:
  - `block` (default): fields stacked, with the object's `fieldsets`;
  - `row`: fields side by side, from about 24rem of editor width;
  - `table`: one row of inputs under a header of labels. Up to three fields from 28rem, more from 40rem.

  Narrower editors, such as phones, stack the fields with their own labels.
- `options.columns` (1–4): fields per row for fields without their own `width`. The default is one per row for `block`, and all fields up to four for `row`.
- `options.collapsible`, `options.collapsed`: show the object as a collapsible group.

```json
{ "name": "ticket", "type": "object", "options": { "layout": "table" }, "fields": [
  { "name": "tier", "type": "string" }, { "name": "price", "type": "number" }, { "name": "seats", "type": "number" }
] }
```
