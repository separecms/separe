---
updated: 2026-12-08
---

# Schema reference

This reference specifies every key of a Separe schema. To learn how to model content, read [Content modeling](../guides/content-modeling.md) instead.

You write a schema in TypeScript with `defineType` and `defineField`. What those helpers return, and what `separe schema deploy` sends, is plain JSON: a list of document types and reusable object types. This reference describes that JSON.

The same JSON is used by the HTTP API, the MCP tools, the Studio's **Schema › Edit JSON** (live schemas) and `separe schema pull`. A JSON example such as `{ "name": "title", "type": "string" }` is `defineField({ name: 'title', type: 'string' })` in code.

**On this page**

- [Pages](#pages)
- [Top level](#top-level)
- [Index](#index)

## Pages

- [Schema: type definition](schema/types.md): every key of a type, the type options, `include`, the featured image, corrections, the document mode, the editor layout and the resolved schema.
- [Schema: fields, conditions and validation](schema/fields.md): every key of a field, conditional fields, validation rules and localization.
- [Schema: field types](schema/field-types.md): the field type catalogue, then `string` to `object`: text, numbers, dates, slugs, references, bylines, inverse and computed fields, arrays and the primary item, the profile type.
- [Schema: media, rich text and other field types](schema/media-and-rich-text.md): `image` and `file`, Portable Text, mentions and synced blocks, `gallery`, `code` and `table`, `color`, `json`, `range`, `embed`, `video`, `audio`, `link`, `user`, `time`, `geopoint`, `country` and `message`.
- [Schema: checks, forms in code and changes](schema/checks-and-changes.md): built-in asset types, naming rules, meta-validation, `defineForm`, schema changes and their impact, versions and the JSON Schema export.

## Top level

```json
{ "types": [ { "name": "post", "type": "document", "fields": [ ... ] } ] }
```

A schema is versioned per project and shared by all datasets of the project. Every save creates a new version. See `GET /v1/projects/:projectId/schema/versions` and [Schema versions](schema/checks-and-changes.md#schema-versions).

## Index

Every key and field type, with the page that specifies it.

### Types and fields

- [Type definition](schema/types.md#type-definition): every key of a document or object type.
- [Type options](schema/types.md#type-options), [Include](schema/types.md#include), [Featured image](schema/types.md#featured-image), [Corrections](schema/types.md#corrections), [Document mode](schema/types.md#document-mode).
- [Editor layout: width, fieldsets, tabs](schema/types.md#editor-layout-width-fieldsets-tabs) and [The resolved schema](schema/types.md#the-resolved-schema).
- [Field definition](schema/fields.md#field-definition): every key of a field.
- [Conditional fields](schema/fields.md#conditional-fields), [Validation rules](schema/fields.md#validation-rules), [Localization](schema/fields.md#localization).

### Field types

Every type with its stored value, settings and rules: [Field type catalogue](schema/field-types.md#field-type-catalogue).

- **Basic:** [`string`, `text`](schema/field-types.md#string-and-text), [`number`](schema/field-types.md#number), [`range`](schema/media-and-rich-text.md#range), [`email`, `url`](schema/field-types.md#url-and-email), [`slug`](schema/field-types.md#slug), [`color`](schema/media-and-rich-text.md#color-and-json).
- **Choice:** [`boolean`](schema/field-types.md#boolean-date-datetime).
- **Content:** [`image`, `file`](schema/media-and-rich-text.md#image-and-file), [`embed`](schema/media-and-rich-text.md#embed), [`video`](schema/media-and-rich-text.md#video), [`audio`](schema/media-and-rich-text.md#audio), [`gallery`, `code`, `table`](schema/media-and-rich-text.md#gallery-code-and-table), [`databaseView`, `callout`, `divider`, `toggle`, `tableOfContents`, `columns`, `equation`, `button`, `breadcrumb`](schema/field-types.md#content-types), [`block`](schema/media-and-rich-text.md#block-portable-text).
- **Relational:** [`reference`](schema/field-types.md#reference), [`byline`](schema/field-types.md#byline), [`link`](schema/media-and-rich-text.md#link), [`user`](schema/media-and-rich-text.md#user), [`mention`](schema/media-and-rich-text.md#mentions-and-internal-links), [`syncedBlock`](schema/media-and-rich-text.md#synced-blocks), [`rollup`](schema/field-types.md#rollup), [`inverse`](schema/field-types.md#inverse).
- **Date:** [`date`, `datetime`](schema/field-types.md#boolean-date-datetime), [`time`](schema/media-and-rich-text.md#time).
- **Location:** [`geopoint`](schema/media-and-rich-text.md#geopoint), [`country`](schema/media-and-rich-text.md#country).
- **Layout:** [`object` and named object types](schema/field-types.md#object-and-named-object-types), [`message`](schema/media-and-rich-text.md#message).
- **Advanced:** [`array`](schema/field-types.md#array) with its [primary item](schema/field-types.md#primary-item), [`json`](schema/media-and-rich-text.md#color-and-json), [`formula`](schema/field-types.md#formula).
- The [profile type](schema/field-types.md#profile-type): the project's custom profile fields.

### Checks and changes

- [Built-in asset types](schema/checks-and-changes.md#built-in-asset-types), [Naming rules](schema/checks-and-changes.md#naming-rules), [Meta-validation](schema/checks-and-changes.md#meta-validation).
- [Forms in code (defineForm)](schema/checks-and-changes.md#forms-in-code-defineform).
- [Schema changes and impact](schema/checks-and-changes.md#schema-changes-and-impact), [Schema versions](schema/checks-and-changes.md#schema-versions), [JSON Schema export](schema/checks-and-changes.md#json-schema-export).
