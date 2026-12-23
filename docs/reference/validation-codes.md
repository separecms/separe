---
updated: 2026-12-23
---

# Validation codes

Every code the document validator emits. Use this page to read a `validation` result or a `422 validation_failed` error. For error codes that are not about validation (permissions, conflicts, parse errors), read the [HTTP API reference](http-api/error-codes.md#error-codes).

Separe validates every document on every write. It reports problems as a list of issues. Each issue names the field, a stable `code`, a level and, where useful, a `hint` an agent can act on.

**On this page**

- [Issue format](#issue-format)
- [When issues block a write](#when-issues-block-a-write)
- [Fields the schema does not have](#fields-the-schema-does-not-have)
- [Error codes](#error-codes)
- [Warning codes](#warning-codes)
- [Sites, translations, page builder and taxonomies](#sites-translations-page-builder-and-taxonomies)
- [Field types](#field-types)
- [Schema meta-validation](#schema-meta-validation)

## Issue format

```json
{
  "path": "categories[3]",
  "keyedPath": "categories[_key==\"e3D4II9X\"]",
  "code": "reference_missing",
  "level": "error",
  "message": "Referenced document does not exist",
  "received": "x",
  "hint": "Find candidates with: *[_type in [\"category\"]]{_id, title, name}"
}
```

- **`path`**: the location with array indexes, meant for people. Localized values add the locale, as in `title.de`.
- **`keyedPath`**: the same location with `_key` selectors for array items. Paste it into a patch `set` or `unset`.
- **`code`**: a stable identifier from the tables below.
- **`level`**: `error` or `warning`. A rule can set its own level with `"level": "warning"`.
- **`message`**: English text. The rule's `message` replaces it when the schema sets one.
- **`received`**: the offending value, when it helps (a slug, a type name, a MIME type).
- **`hint`**: the next step, often a GROQ-lite query that finds valid values.
- **`suggestion`**: a value that would pass, when there is one. A taken slug (`unique`) suggests a free one, such as `my-post-2`.

The validator collects every issue in one pass, up to 100 per document.

## When issues block a write

| Write | Errors | Warnings |
|---|---|---|
| Draft write (REST actions or mutations, the default) | Saved, returned in `validation[]` | Saved |
| Draft write with `strict: true` | `422 validation_failed` | Saved |
| Write to a published id, including `publish` | `422 validation_failed` | Saved |
| `POST /data/validate`, `validate_documents` | Reported only | Reported only |

MCP write tools are strict by default. A strict write by an agent also refuses a field the schema does not have: see [Fields the schema does not have](#fields-the-schema-does-not-have).

### The error envelope

A rejected write returns this envelope:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "drafts.quote-1 has 1 error(s)",
    "details": [
      { "documentId": "drafts.quote-1", "path": "name", "keyedPath": "name", "code": "required",
        "level": "error", "message": "Required", "hint": "name is a required string field" }
    ],
    "hint": "Fix the listed paths (keyedPath works in patch set/unset)."
  }
}
```

- `details` is a flat list of issues. Each issue names the `documentId` it belongs to.
- Every route that answers `422 validation_failed` uses this shape: actions, mutations, MCP write tools, imports and [form submissions](../guides/forms.md).
- The envelope always has `code`, `message`, `details[]` and `hint`. Every issue has `path`, `keyedPath`, `code`, `level` and `message`.

### Form submissions

Form submissions are the one variation. Nothing was stored, so issues have no `documentId`. They never carry `received` or a per-issue `hint`, so submitted input is not reflected back to the visitor:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Submission has 1 error(s)",
    "details": [
      { "path": "email", "keyedPath": "email", "code": "invalid_email",
        "level": "error", "message": "Invalid email address" }
    ],
    "hint": "Fix the listed fields and submit again."
  }
}
```

## Fields the schema does not have

A value with no field in the schema is kept and reported as an `unknown_field` warning. That is what makes removing a field safe: the data stays until you move or clean it up ([Data integrity](../guides/data-integrity.md)).

A strict write by an agent is different. A field name the agent mistyped would otherwise stay in the document, so the write is refused:

- **Which writes:** strict writes made in an MCP tool call or in a tool call of an AI run (the Studio assistant, custom agents). That covers `create_document`, `edit_document`, `mutate`, `run_document_actions`, `upsert_documents`, `upsert_terms` and the synced block tools, all strict by default, and `call_api` routes called with `strict: true`.
- **What happens:** `422 field_not_in_schema`. Nothing is written, and a dry run answers the same error.
- **Not refused:** writes with `strict: false` (saved with the warning), every HTTP write of a website, the CLI or the Studio, and keys that start with `_` (system keys, never schema fields).

The error names every refused value:

```json
{
  "error": {
    "code": "field_not_in_schema",
    "message": "post has no field \"titel\"",
    "details": [
      { "documentId": "drafts.post-1", "type": "post", "path": "titel", "keyedPath": "titel",
        "didYouMean": "title", "fields": ["title", "slug", "body"] }
    ],
    "hint": "Did you mean \"titel\" → \"title\"? get_schema { type: \"post\" } lists the fields of the type and the value shape of each. Nothing was written. A value stored before its field left the schema is kept and can be removed with unset"
  }
}
```

- **`path`** and **`keyedPath`**: where the value is. Nested objects, array items (`blocks[_key=="q1"].txt`) and localized fields (`card.en.labell`) name the exact place.
- **`didYouMean`**: the nearest field name at that level, when one is close (a typo of one or two letters, or another case). Inside media values it is the nearest key of the item: a video track (`kind`, `lang`, `label`, `asset`, `default`), an audio chapter (`start`, `title`), a transcript and its segments (`start`, `end`, `text`).
- **`fields`**: the field names at that level.

A value the document already holds stays editable:

- An edit that leaves a stored unknown value as it is passes. So does a publish, a duplicate, a translation or a template copy that carries it along.
- `unset` removes it: `edit_document { id, unset: ["subtitle"] }`.
- A stored key that is no field name, such as one with a space from an import, works the same way. Name it by its exact spelling: `unset: ["seo.old key"]`.
- A key with a dot, a bracket or a quote cannot be named in a path. Set its parent object without it: `set: { seo: { metaTitle: "…" } }`.
- Setting it to a new value is refused like any other unknown field.

`upsert_documents` reports the field per row in its dry run (`rows[].errors[]` with `code: "field_not_in_schema"`).

## Error codes

| Code | Raised when | Typical fix |
|---|---|---|
| `required` | A required value is missing or empty. | Set the field. |
| `type_mismatch` | The value has the wrong JSON type or shape. | Send the stored shape from the [schema reference](schema/field-types.md#field-types). |
| `not_in_list` | A value is outside the field's list of allowed values. | Use one of the values in `hint`. |
| `min` | The value is below a `min` rule. | |
| `max` | The value is above a `max` rule, a slug is too long, or a note has more than 50 [properties of its own](../guides/notes.md#icon-cover-and-properties). | |
| `length` | A string or array is not exactly `length` long. | |
| `regex` | A string does not match `regex`, or a slug has invalid characters. | |
| `regex_timeout` | A `regex` rule or a `matches` condition took too long on this value. | Simplify the pattern (`hint`). |
| `integer` | A number with `integer: true` has a fraction. | |
| `invalid_date` | A `date` is not `YYYY-MM-DD`, a `datetime` cannot be parsed, or either names a day the calendar does not have (`2026-02-30`). | Use ISO 8601, e.g. `2026-11-06T10:00:00Z`. |
| `invalid_url` | A `url` cannot be parsed, or its scheme is not allowed. | |
| `invalid_email` | An `email` does not look like `name@domain.tld`. | |
| `unique` | The value is already used by another document, or repeats in an array (`unique: true`; object items are compared without `_key`). | Pick another value. |
| `reference_type` | The referenced document's `_type` is not in the field's `to`. | Query candidates with the `hint`. |
| `reference_missing` | The referenced id does not exist. | Create or publish the target first, or publish both in one request. |
| `type_not_readable` | `validate` got a document of a type the principal cannot read. | Validate only types you can read. `get_schema` lists them. |
| `reference_draft_id` | A `_ref` starts with `drafts.`. | Reference the published id. The `hint` shows it. |
| `asset_missing` | An `image` or `file` value points at an asset that does not exist. | Upload first, then use the returned `_id`. |
| `asset_type` | The asset's MIME type does not match `options.accept`. | |
| `asset_too_large` | The asset is larger than the field's `options.maxSize`. | |
| `alt_text_missing` | An image in the document has no alt text. | |
| `unknown_member_type` | An array item's `_type` is not one of the field's `of` members, or a mention the block does not allow ([details](#details)). | Use one of the types in `hint`, or add the `mention` member to the block. |
| `duplicate_key` | Two items in the same array share a `_key`. | Drop one `_key`. The server assigns missing keys. |
| `duplicate_reference` | An array of references lists the same document twice. Reported at the repeat. | Remove the repeat, or set `unique: false` on the array to allow repeats. |
| `empty_item` | An array item is a reference without `_ref`. | Pick a document, or remove the item. |
| `primary_not_in_list` | The [primary item](schema/field-types.md#primary-item) is not one of the array's items. Reported at the primary field, such as `primaryCategory`. | Set the primary to one of the items in the `hint`, or add it to the array. |
| `property_value` | A [note's own property](../guides/notes.md#icon-cover-and-properties) holds a value that does not match its `kind` or its `options` ([details](#details)). | Set the value the `hint` describes, `null` to clear it, or change `kind`. |
| `duplicate_property` | Two properties of a note have the same name, ignoring case. Reported at the second one's `name`. | Rename one, or merge their values. |
| `unknown_locale` | A localized field has a key that is not a project locale. | Use a locale from `hint`, or add it in settings. |
| `custom` | A custom `{ "expr": "..." }` rule did not evaluate to `true`. | |

### Details

- **`required`**: empty means `null`, `""`, `[]`, an image without `asset` or a reference without `_ref`. For localized fields, only the default locale is required.
- **`type_mismatch`**: for example `Expected hex colour like #ff8800, got string`, a reference that is not an object, a geopoint without `lat` or `lng`, or an unknown `_type` on the document.
- **`not_in_list`**: raised when:
  - a `string` or `number` with `options.list` holds another value;
  - an array of strings with `options.list` holds an item outside it;
  - a block uses a style not in `options.styles`;
  - a `gallery` has a `display` other than `grid` or `carousel`;
  - a `code` value's `language` is not in the field's `languages` (or `languageAlternatives`).
- **`min`**: counts characters for strings, items for arrays, images for a `gallery` (reported at `images`), the value for numbers and the date for `date` and `datetime`.
- **`max`**: as `min`. Also raised when a slug is longer than `options.maxLength` (default 96).
- **`regex`**: also raised when the string matches a rule with `invert: true`, and when a slug contains characters other than letters, digits, `-`, `_` and `/`.
- **`unknown_member_type`** for a [mention](schema/media-and-rich-text.md#mentions-and-internal-links) in rich text: the block has no `mention` member, a person is mentioned where the member has no `people: true`, or a document is mentioned where the member has only people.
- **`property_value`**: reported at `extraProperties[i].value`.
  - An error when a value does not match the property's `kind`, or a `select` or `multiSelect` value is not one of its `options`.
  - A warning when a property of another kind has `options`, or a property that is not a `relation` has `to`.
  - A `relation` property reports `reference_type` and `reference_missing` for its targets.
- **`regex_timeout`**: the server runs developer patterns (`regex` rules, `matches` conditions, `pattern` in automation input schemas) with a time limit of 25 ms of CPU time. So one careless pattern cannot stall the server on a crafted value.
  - A busy machine does not cause a timeout: only the time the match really ran counts. Simple patterns (no backreference, lookaround or quantified group) on values of ordinary length need no clock at all.
  - The value is not accepted: the write or the form submission fails with this error at the field.
  - The server logs the pattern once (`[separe] regex_timeout: …`). After that it gets 5 ms per value.
  - After five timeouts of a pattern in one write, its other values in that write fail with this error without being tested, so a long list of crafted values cannot hold the server either.
  - Nested quantifiers such as `(a+)+` or `(a|a)*` backtrack exponentially. Rewrite them (`a+`), and anchor the pattern.
  - The Studio checks patterns in the browser, without a limit; the server's answer decides.
- **`invalid_url`**: the allowed schemes are `options.scheme`, by default `http`, `https`, `mailto` and `tel`. Relative paths need `options.allowRelative`.
- **`unique`**: a slug is unique by default, and so is a scalar with `unique: true`. The value counts as used when another document of the same type in the dataset has it, draft or published. For a slug the issue has `suggestion`, a free slug (`my-post-2`), and a hint that names it. Also raised for duplicate primitives in an array with `unique: true`.
- **`reference_missing`**: an **error when publishing**, a warning in drafts and for weak references. In `validate` results of a principal with a read scope, documents it cannot read count as missing. A form submission is stricter: every reference must name a published document that anonymous visitors can read, weak ones too, and a draft or a private document counts as missing ([Link the document the page shows](../guides/forms.md#link-the-document-the-page-shows)).
- **`integrity_move_refused`** (422): a [data clean-up](../guides/data-integrity.md) was asked to move an unknown value to a field that does not accept it. The stored version is skipped with this reason. Move the value to a field of a matching type (`moveTargets` of the check lists them), or remove it.
- **`type_not_readable`**: raised by `POST /data/validate` and MCP `validate_documents`. The type is outside the principal's read scope: a type scope (`types.read`) that does not name it, such as a custom role's read list or a token without the private type. The document is not validated, so uniqueness and reference checks cannot reveal hidden documents.
- **`not_found`**: MCP `validate_documents` with an id that matches no document the caller can read. The id is in the result with `valid: false`. A plain id validates the document's draft when it has one, else the published version; `drafts.<id>` validates only the draft.
- **`asset_missing`**: also raised when an `image` field points at an asset that is not an image, and for a private file of the media library when the token may not see it ([Who opens a private file](../guides/images-and-media/private-files.md#who-opens-a-private-file)). A page whose published version already uses the file stays valid.
- **`asset_too_large`**: `options.maxSize` is in bytes. `received` is the size.
- **`alt_text_missing`**: an image counts as having alt text when it has its own `alt`, or the asset has alt text in the document's language. The language falls back as usual, then to the asset's default `altText`. This is the resolver of `separe::imageAlt`. One issue per image:
  - when the schema declares the `alt` sub-field `required`, the issue is an error at `alt`, and the rule's `message` is kept;
  - otherwise the issue is at the image, and its level follows `settings.media.altText`: a warning with `"warn"` (the default), an error when the document is published with `"required"` (a warning on drafts), and nothing with `"optional"`.

  See [Media settings](../guides/images-and-media.md#media-settings).
- **`custom`**: the message is the rule's `message`.

## Warning codes

| Code | Raised when |
|---|---|
| `unknown_field` | The document has a field the schema does not define. |
| `missing_translation` | A localized field has a value in some locale but not in this one. |
| `localization_shape` | A localized value is plain, or a plain value is a locale map. |
| `deprecated_field` | A field marked `deprecated` has a value. |
| `reference_missing` | As above, for drafts and weak references. |
| `asset_private` | A document that reaches the website uses a private file of the media library. |
| `table_uneven_rows` | A `table` has rows with different numbers of cells. |
| `code_line_out_of_range` | A `code` value highlights a line past the end of its code. |
| `markdown_flattened` | Markdown sent to a Portable Text field had something the field has no block for, so it was stored as text. |
| `datetime_without_zone` | A `datetime` value was sent without a time zone, so it was read in the server's time zone. |

- **`unknown_field`**: the data is kept. This is what makes removing a field safe. A strict write by an agent refuses a new one: [Fields the schema does not have](#fields-the-schema-does-not-have).
- **`missing_translation`**: only for non-default locales, and only for the locales the document's sites serve (`_sites`; a site without its own language list serves all).
- **`localization_shape`**: a localized field holds a plain value, or a non-localized field holds a locale map. Reads are lenient, and the next write normalizes the value.
- **`deprecated_field`**: the message carries the deprecation reason.
- **`asset_private`**: publishing works, and readers do not get the file. `received` is the asset id. Not raised in private documents and private datasets ([On a published page](../guides/images-and-media/private-files.md#on-a-published-page)).
- **`table_uneven_rows`**: reported at the first row that differs from the widest. The `hint` says to give every row the same number of cells (`""` for an empty cell).
- **`code_line_out_of_range`**: the line numbers are kept. The `hint` names the valid range.
- **`markdown_flattened`**: one warning per block and construct, at the block's `path`. `received` names the construct: `code block`, `table`, `image`, `horizontal rule`, `html`, `footnote`, `link reference` or `shortcode`. The `hint` says what to send instead, or which member to add to the field. Dry runs report it too ([Markdown: what the server converts](../guides/migrating/markdown.md#what-the-server-converts)).
- **`datetime_without_zone`**: one warning per value, at its `path` (a localized value under its language, `startsAt.en`). `received` is the value as sent, such as `2024-05-03 09:00:00`. The message names the server's time zone and the UTC value it stored. The `hint` says to send an offset or `Z`. Dry runs report it too; values with `Z`, an offset or a zone name, and plain ISO dates (`2024-05-03`, read as UTC), have none.

Any rule with `"level": "warning"` also produces a warning instead of an error, with the rule's own code (`max`, `regex`, …).

## Sites, translations, page builder and taxonomies

These codes come from the multisite, document-level i18n, URL routing, page builder and taxonomy features.

| Code | Level | Raised when |
|---|---|---|
| `sites_required` | error on publish, warning in drafts | A site-scoped document has no `_sites`. |
| `unknown_site` | error | `_sites` names an unknown site, or a per-site singleton id is wrong. |
| `duplicate_site` | error | A site appears twice in `_sites`. |
| `lang_missing` | error on publish, warning in drafts | A document-level i18n document has no `_lang`. |
| `locale_not_on_site` | warning | None of the document's sites serves its `_lang`. |
| `translation_self` | error | `_translationOf` points at the document itself. |
| `translation_source_missing` | error on publish, warning in drafts | The source document does not exist. |
| `translation_type` | error | The source has a different `_type`. |
| `translation_chain` | error | The source is itself a translation. The `hint` names the real source. |
| `translation_exists` | error | The group already has a document in this language. |
| `path_conflict` | error | Another published document already has this URL on the same site. |
| `path_invalid` | error | The document's URL cannot be built. |
| `visibility_window` | error | An array item's `_visibleUntil` is not later than its `_visibleFrom`. |
| `term_cycle` | error | A taxonomy term's `parent` chain loops back to itself. |
| `max_depth` | error | A term is nested deeper than the taxonomy's `maxDepth`. |
| `tree_cycle` | error | A tree page is its own parent, or its parent is in its own subtree. |
| `tree_max_depth` | error | A tree page, or a page below it, would sit deeper than `maxDepth`. |
| `tree_parent_language` | error | A page of a translatable tree has a parent in another language. |
| `term_not_leaf` | error | A `terms` field with `leafOnly` points at a term that has children. |

- **`unknown_site`**: `_sites` names a site the project does not have, or a per-site singleton id does not match `<type>--<siteId>`.
- **`translation_exists`**: also raised when the source is in this language.
- **`path_conflict`**: for a type with a [permalink](../guides/urls-and-routing.md). Reported at the slug, and `received` is the URL. Validation reports it. Publishing fails with `409 path_conflict`.
- **`path_invalid`**: the parent chain loops, is nested too deep or has an unpublished parent, or a date the permalink needs is missing.
- **`tree_cycle`**: for a [tree type](../guides/knowledge-base.md#the-tree-option). Reported at `parent`.
- **`tree_max_depth`**: reported at `parent`. The hint names the deepest allowed parent level.
- **`tree_parent_language`**: for a tree type with `i18n: "document"`, where each language has its own tree ([Translatable page trees](../guides/knowledge-base.md#translatable-page-trees)). Reported at `parent`. Pick a parent in the page's language, or leave it empty for the top level.

Other rules for these features:

- Errors inside an array item with `_hidden: true` are reported as warnings with `"downgraded": true`. A disabled section never blocks publishing.
- `variant` values are checked with `not_in_list`.
- Invalid `_visibleFrom` and `_visibleUntil` values are reported with `invalid_date`.

Details: [Multisite](../guides/multisite.md), [Localization](../guides/localization.md), [Page builder](../guides/page-builder.md#validation-codes).

## Field types

Codes from the [field type registry](schema/field-types.md#field-types). Every issue carries a `path` and `keyedPath` that point at the value, or at the part of it, such as `cta.href`.

| Code | Level | Raised when | Typical fix |
|---|---|---|---|
| `choice_not_allowed` | error | A `color` with `paletteOnly` is not a palette colour. | Use a value from `hint`. |
| `step` | error | A `range` or `time` value is not on its `step`. | The `hint` shows the nearest valid value. |
| `invalid_time` | error | A `time` is not `"HH:mm"`. | `"9:30 pm"` and `"9:30"` are normalized on write. |
| `invalid_link` | error | A `link` lacks what its `kind` needs. | Send a plain string. |
| `link_kind_not_allowed` | error | The link's `kind` is not in the field's `options.kinds`. | Use a kind from `hint`. |
| `link_kind_not_allowed` | warning | Rich text: a link to a document in a block without [`options.links.internal`](schema/media-and-rich-text.md#mentions-and-internal-links). The link is kept; the Studio cannot edit it there. An **error** for a link to a URL in a block with `external: false`. | Turn internal links on for the block, or link a URL. |
| `block_missing` | warning | `block` of a mention or of a link to a document is not the `_key` of a block in the target. The link opens the document. | Use a `_key` from the target's rich text, or remove `block`. |
| `synced_block_cycle` | error | A [synced block](../guides/notion-style-pages/connected-pages.md#synced-blocks) shows the document it is in, directly or through the synced blocks of other originals (drafts and published versions). The draft is kept; publishing is refused. | Pick another original, or remove the synced block that leads back. |
| `synced_block_limit` | error | A [synced block](../guides/notion-style-pages/connected-pages.md#cycles) leads to more than 100 originals through the synced blocks of other originals. | Show fewer originals inside originals. |
| `invalid_embed` | error | An `embed` has no http(s) `url`. | Send the URL as a string. |
| `embed_provider_not_allowed` | error | The embed's provider is not in `options.providers`. | |
| `video_source_conflict` | error | A `video` has both an `asset` and a `url`. | Keep one source. |
| `video_source_not_allowed` | error | The video's `url` provider is not allowed by `options.external`. | Upload the file, or allow the provider. |
| `invalid_video_url` | error | A video's `url` is not http(s). | |
| `invalid_video_track` | error | A track's `kind`, `lang` or file is invalid. | Upload the `.vtt` file with `upload_asset`. |
| `duplicate_video_track` | warning | Two tracks share a `kind` and `lang`. | |
| `video_autoplay_unmuted` | warning | `autoplay` is set without `muted`. Browsers will not start it. | Set `muted: true`. |
| `audio_too_long` | error | An `audio` file is longer than the field's `options.maxDuration` (the duration the server read from the file). | Trim it or upload a shorter file. |
| `invalid_audio_chapter` | error, warning | A chapter has no `title` or a `start` that is not seconds ≥ 0 (errors), or it starts after the end or out of order (warnings). | Use seconds or a time such as `"12:30"`; sort by `start`. |
| `audio_cover_disabled` | warning | An `audio` value has a `cover` on a field with `options.cover: false`. | Remove `cover`. |
| `invalid_audio_transcript` | error | The `transcript` of an audio or video value has a `lang` that is not a language tag, or a segment without `start ≤ end` or `text`. | Fix the line in the Studio's **Transcript** panel, or transcribe again. |
| `invalid_hotspot_crop` | error | An image's or a gallery image's `hotspot` or `crop` is not an object of fractions 0–1, or the crop leaves nothing. | Send `hotspot` `{ x, y, width, height }` and `crop` `{ top, bottom, left, right }`, or leave both out for the library's default. |
| `invalid_image_point` | error | A point of an image with `options.points` is not `{ x, y, ref | href, label? }`: `x` or `y` outside 0–1, both `ref` and `href`, an `href` that is not a URL or a path, an `href` on a field with `links: false`, a label that is not text, or neither a target nor a label. A `ref` gets the reference checks (`reference_missing`, `reference_type`). | The hint has the shape. `x` and `y` are fractions of the original image. |
| `too_many_image_points` | error | An image has more points than `options.points.max`. | Remove points. |
| `invalid_geopoint` | error | `lat` is outside −90…90 or `lng` outside −180…180. | |
| `invalid_geometry` | error | A map field's GeoJSON value is invalid. | GeoJSON puts longitude first. |
| `outside_bounds` | error | A map position lies outside the field's `options.bounds`. | |
| `invalid_color` | error | An 8-digit (alpha) colour on a field with `options.alpha: false`. | |
| `invalid_country` | error | A `country` value is not an ISO 3166-1 alpha-2 code (or `XK`). | Send the upper-case code from `hint`, e.g. `"SK"`. |
| `country_not_allowed` | error | A `country` value is outside `options.countries` or listed in `options.exclude`. | Use a code from `hint`. |
| `byline_duplicate` | error | A [byline](schema/field-types.md#byline) credits the same person twice in one role. Reported at the repeat. | Remove the repeat. One person may hold two roles. |
| `byline_person_missing` | error | A byline credit has no person. | Set `person` to an id, or remove the credit. |
| `byline_no_author` | error | A required byline has credits, but none with the role `author`. | Give one credit the role `author`; the first author is the lead author. |
| `user_missing` | warning | A `user` value, or a [person mention](../guides/notion-style-pages/connected-pages.md#mentions-of-people), is not a member of the project. A mentioned person is not notified. | Pick a member. |
| `mention_no_access` | warning | A [person mention](../guides/notion-style-pages/connected-pages.md#mentions-of-people) names a member who cannot read this document (the dataset, the type or the document's visibility). The text is saved; they are not notified. | Mention someone from `list_mentionable_people`, or give them access. |
| `user_role_not_allowed` | warning | The member's role is not in `options.roles`. | |
| `field_type_error` | warning | A plugin field type threw while validating. | Fix or update the plugin. |

- **`step`**: a `range` value must be `min` plus a multiple of `step`. A `time` must be on its minute `step`.
- **`invalid_time`**: with `options.seconds`, the format is `"HH:mm:ss"`.
- **`invalid_link`**: each `kind` needs:
  - internal and file: a `reference`;
  - external: an http(s) URL or a `/path` in `href`;
  - email: an email address;
  - phone: a phone number;
  - anchor: an element id in `anchor`.

  Plain strings are accepted: `"https://…"`, `"/about"`, `"mailto:…"`, `"tel:…"` and `"#id"`.
- **`video_source_not_allowed`**: by default only uploads are allowed.
- **`invalid_video_track`**: a track has an unknown `kind`, a `lang` that is not a language tag, or no WebVTT file.
- **`audio_too_long`**: half a second of slack covers rounded durations. A file in an audio field is also checked with `asset_type` (`options.accept`, default `audio/*`) and `asset_too_large` (`options.maxSize`).
- **`invalid_geometry`**: for a map field with `options.geometry`. Raised for the wrong GeoJSON type, a position that is not `[lng, lat]` in range, too few positions, an open polygon ring, more than 10,000 positions, or a polygon hole that lies outside the outer ring, crosses it or overlaps another hole. A hole may touch the outline. Unknown keys are a warning. Lists of `{ lat, lng }` are accepted.
- **`user_missing`**: list the members with `GET /v1/projects/:id/members`. For a mention, list who may be mentioned with `GET /p/:id/v1/mentions/:dataset/people?documentId=<id>`.
- **`field_type_error`**: the value was not checked.

Rules that apply to every field type:

- `required` also covers values a type considers empty: a `link` without `kind`, `href` or `reference`, an `embed` without `url`, a `video` without `asset` or `url`, and an `audio` without `asset`.
- Item counts of arrays are `validation.min` and `validation.max` rules, and use the usual `min` and `max` codes. As in Sanity, they apply to non-empty values only. Add `required` when a list must not be empty.
- A field whose `hidden` condition holds is not validated at all. `hidden: true` does not skip validation.
- A condition on `required` turns it on only while the condition holds.

## Schema meta-validation

Schema definitions are validated too. Saving an invalid schema returns `422 invalid_schema`. Its `details` is a list of `{ path, message, code?, hint? }`, and `path` points into the whole schema:

```json
{
  "error": {
    "code": "invalid_schema",
    "message": "Schema has 2 problem(s)",
    "details": [
      { "path": "types[8].fields[0].type",
        "message": "Unknown field type \"author\". Use one of: string, text, number, ... or an object type name. \"author\" is a document type: use { \"type\": \"reference\", \"to\": [{ \"type\": \"author\" }] }" },
      { "path": "types[8].fields[1].name",
        "message": "Field name must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$ (no leading underscore)" }
    ],
    "hint": "Fix the listed paths; field types: string, text, number, ..."
  }
}
```

Some problems also carry a stable `code` and a `hint`, so an agent can act on them without reading the message. A problem without a `code` has `path` and `message` only.

The problems met most when creating a type:

- **`invalid_type_name`**: the type name breaks the naming rule. The hint gives the name in camelCase.
- **`reserved_type_name`**: the name starts with `separe`, or every JavaScript object has a property of that name (`constructor`, `toString`).
- **`duplicate_type_name`**: two types share a name.
- **`invalid_field_name`**: the field name breaks the naming rule. The hint gives a name that fits.
- **`reserved_field_name`**: every JavaScript object has a property of that name.
- **`duplicate_field_name`**: two fields of one type or object share a name.
- **`unknown_field_type`**: no field type or object type has that name. For a near miss such as `strng` the hint names the closest type (`Did you mean "string"?`), and it points to `get_schema { format: "field-types" }`. For a document type it gives the reference to use instead.
- **`invalid_singleton`**: `singleton` is not `true`, `false` or `"perSite"`.
- **`reference_missing_to`**: a reference has no `to`. The hint lists the document types.
- **`unknown_reference_target`**: `to` names a type that is not a document type of the schema. The hint names the closest one, or lists them. It also says to create the type in the same call (`upsert_type { types }`, `PATCH …/schema`) or first: types saved together resolve their references in any order.
- **`array_missing_of`**: an array has no `of`. The hint shows the usual members.
- **`invalid_rule`**: a `validation` entry is not an object, such as a Sanity rule function (`Rule => Rule.required()`) sent as text. The hint shows the rule objects to write instead: `{ "required": true }`, `{ "min": 1, "max": 80 }`, `{ "regex": "…" }` or `{ "expr": "…" }`.
- **`unknown_rule`**: a rule has a key that is not a rule. The hint lists the rule keys.
- **`byline_missing_to`**: a [byline](schema/field-types.md#byline) has no `to`. The hint lists the document types.
- **`byline_roles_invalid`**: an entry of a byline's `options.roles` is not a camelCase value or `{ title, value }`, repeats a role or repeats a built-in one.
- **`byline_not_field`**: a byline is an array member; it is a field of its own.
- **`byline_field_localized`**: a byline field, or the field `options.byline` names, has a value per language.
- **`byline_field_unknown`**, **`byline_field_type`**: [`options.byline`](schema/types.md#type-options) names no top-level field, or a field that is not a byline or a reference. The hint lists the fields that fit.

```json
{ "path": "types[8].fields[0].type", "code": "unknown_field_type",
  "message": "Unknown field type \"strng\". Use one of: string, text, number, ... or an object type name.",
  "hint": "Did you mean \"string\"? get_schema { format: \"field-types\" } (GET /v1/field-types) describes every field type" }
```

`separe schema diff` and `deploy` print the code before the message and the hint under it. The Studio's type builder and the Add document type wizard show the hint under the problem.

The [rollups and formulas](schema/field-types.md#rollup) check reports these codes:

- **`rollup_unknown_relation`**: `relation` is missing, or is not a reference field, an array of references or an inverse field of the type.
- **`rollup_unknown_property`**: the related type has no such field, or the calc needs a `property`.
- **`rollup_calc_mismatch`**: the calc does not fit the property, such as `sum` of a text, or `calc` is not one of the calcs.
- **`rollup_of_rollup`**: the property, or a field `where` reads, is a rollup, a formula or an inverse field of the related type.
- **`rollup_where_invalid`**: `where` does not parse, uses a parameter, or is longer than 500 characters.
- **`formula_parse_error`**: the expression does not parse, or uses a parameter, `identity()`, `*[...]` or an unknown function.
- **`formula_unknown_field`**: the expression names a field the type does not have.
- **`formula_cycle`**: formulas name each other in a circle.
- **`formula_returns_mismatch`**: the expression clearly gives another kind than `returns`.
- **`computed_in_scope`**: a computed field is named inside a filter or projection, after `->` or through `^`, where it is not computed.
- **`computed_too_large`**: the compiled expression would be longer than 4,000 characters. A formula holds what it reads (formulas, rollups, inverse relations), each once.
- **`computed_field_invalid`**: any other problem: not a top-level field of a document type, `localized`, `validation` or `initialValue`, an unknown option, a bad `returns`.

The [private fields](schema/fields.md#private-fields) check reports these codes:

- **`private_field_place`**: `visibility` where it cannot apply: a field of an object type, a nested field, a slug, a computed field, or a group or fieldset of an object type.
- **`private_field_group`**: a field marked `visibility: "public"` in a private group or fieldset. A field cannot be more public than its group.

```json
{ "path": "types[3].fields[14].options.calc", "code": "rollup_calc_mismatch",
  "message": "sum needs a number property; \"title\" is a string value",
  "hint": "count, count_values, percent_empty, show_original fit a string property; for sum, pick a number field: Fields: points" }
```

The full list of meta-validation rules is in the [schema reference](schema/checks-and-changes.md#meta-validation). Error codes that are not about validation are listed in the [HTTP API reference](http-api/error-codes.md#error-codes).
