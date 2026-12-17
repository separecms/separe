---
updated: 2026-12-17
---

# Schema: checks, forms in code and changes

The built-in asset types, naming rules and the checks every schema passes, forms in code, how a change is classified, schema versions and the JSON Schema export.

The top level of a schema and the index of every key and field type are on the [Schema reference](../schema.md).

**On this page**

- [Built-in asset types](#built-in-asset-types)
- [Naming rules](#naming-rules)
- [Meta-validation](#meta-validation)
- [Forms in code (defineForm)](#forms-in-code-defineform)
- [Schema changes and impact](#schema-changes-and-impact)
- [Schema versions](#schema-versions)
- [JSON Schema export](#json-schema-export)

## Built-in asset types

Every schema implicitly contains two document types:

| Type | Editable fields |
|---|---|
| `separe.imageAsset` | `title`, `altText`, `altTextI18n`, `description`, `tags`, `creditLine`, `source`, `license`, `hotspot`, `crop` |
| `separe.fileAsset` | `title`, `description`, `tags`, `creditLine`, `source`, `license` |

Asset documents are created only by uploads. Patches to other fields are ignored. See [Images and media](../../guides/images-and-media/library.md#the-asset-document) for the full document.

## Naming rules

| Item | Pattern |
|---|---|
| Type name | `^[a-z][a-zA-Z0-9]{0,63}$`, not starting with `separe`, not `constructor`, `toString`, `valueOf` or another name every JavaScript object has |
| Field name | `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`, with the same reserved names |
| Document `_id` | `^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$`, with an optional `drafts.` prefix; no other dots |
| Singleton `_id` | the type name; `<type>--<siteId>` for per-site singletons |
| Dataset name | `^[a-z0-9][a-z0-9_-]{0,63}$` |

## Meta-validation

Every schema save is checked before anything is stored. Problems return `422 invalid_schema` with `{ path, message }` details. The ones met most when creating a type also have a stable `code` and a `hint` ([codes and an example](../validation-codes.md#schema-meta-validation)). The checks:

- The schema is `{ "types": [...] }`. Type names are unique and match the naming rule, and `separe*` names are reserved.
- `type` is `document` or `object`. Only document types can be singletons. `fields` is an array.
- `taxonomy` is an object with `hierarchical` / `maxDepth`, and `maxDepth` needs `hierarchical`. It sits on a non-singleton document type whose own fields do not reuse the built-in term field names.
- `tree` is an object with `maxDepth` (1–20) / `orderable` (boolean). It sits on a non-singleton document type that is not a taxonomy, and whose own fields are not named `parent` or `order`.
- `perDocumentVisibility` is a boolean on a document type that is not a form type.
- `featuredImage` sits on a document type. It is `true`, `false`, a field name or `{ field?, required?, title? }`. A named field is a top-level, non-localized `image` field of the type. With `true` (or no `field`), the type's own fields are not named `featuredImage`.
- Field names match the naming rule and are unique within their object.
- Field types are known field types or object type names. Using a document type name as a field type suggests a reference.
- `block` appears only inside `of`.
- Arrays have a non-empty `of`, do not mix primitive and object members, do not nest arrays, and give every inline object member a unique `name`.
- Objects have at least one field.
- References have a non-empty `to` that names document types.
- Slug `options.source` is a string.
- `group` names exist in the type's `groups`.
- Rule keys are known, and `regex` compiles. Custom `expr`, `preview.select` and type-level rules parse as GROQ-lite.
- Localized fields are not nested in other localized fields.
- Each field type checks its own settings (lists, layouts, kinds, palettes, steps …) with exact paths such as `types[0].fields[3].options.list[2].value`.
- `width` is a known width, and `fieldset` names a declared fieldset.
- `hidden`, `readOnly` and `validation.required` are `true`, `false` or a well-formed condition, and the sibling field names in it exist.
- `conditions`, `requiredIf` and `readOnlyIf` are refused. The message names the replacement: `hidden` with the opposite condition, `validation.required`, `readOnly`.
- `defaultValue` is refused: the key is `initialValue`.
- `user`, `message` and `mention` are not array members.
- `translatable` is refused: the key is `options.translate`.
- Rollups and formulas are top-level fields of document types; their relations, properties, calcs, expressions and `returns` fit, and formulas do not name each other in a circle. Each problem has a `code` and a `hint` ([rollup](field-types.md#rollup), [formula](field-types.md#formula)).
- `options.leafOnly` and `options.allowCreate` sit on references to one taxonomy. `leafOnly` needs a hierarchical one.
- A form type's `form` holds only schema keys: `enabled`, `fields`, `honeypot`, `maxFileMb`, `accept`, `maxFiles`, `publishOnSubmit`, `requireToken`, `studioCreate` (a boolean). Operational settings such as `notify` are rejected, with a pointer to the form settings.

## Forms in code (defineForm)

`defineForm({ name, title?, fields, ...options })` from `separe/forms` returns a private document type with the form enabled. See [Define a form in your frontend's schema](../../guides/forms.md#define-a-form-in-your-frontends-schema).

**Fields.** Each field is one of:

- Website shorthand, mapped to a schema field with validation rules. It is the same mapping as `create_form`, and `select` becomes a `string` with `options.list`. `type` is one of `string`, `text`, `email`, `phone`, `url`, `number`, `boolean`, `date`, `select`, `file`, `reference`.

  ```text
  { name, type, title?, required?, min?, max?, pattern?, options?, consent?, description?, to?, multiple? }
  ```

- `reference` needs `to`: a type name, a list of up to 20 of them, or `[{ type }]`. It becomes a weak `reference` field. With `multiple: true` it becomes an array of weak references with a `max` rule (default 10, at most 20).

  ```ts
  { name: 'listing', type: 'reference', to: 'listing', required: true }
  // → { name: 'listing', type: 'reference', title: 'Listing',
  //     to: [{ type: 'listing' }], weak: true, validation: { required: true } }
  { name: 'related', type: 'reference', to: ['post', 'event'], multiple: true }
  // → { name: 'related', type: 'array', title: 'Related', validation: { max: 10 },
  //     of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'event' }], weak: true }] }
  ```

- Meta-validation refuses a reference field (or an array of references) that a form accepts when a `to` type is private or a form ([Link the document the page shows](../../guides/forms.md#link-the-document-the-page-shows)).

- A full field definition: anything with `validation`, or another type, such as a `readOnly` internal note.

**Options.**

- The schema keys of the form: `enabled`, `honeypot`, `maxFileMb`, `accept`, `maxFiles`, `publishOnSubmit`, `requireToken`, `studioCreate`.
- Type keys: `description`, `icon`, `preview`, `siteScoped`, `i18n`, `groups`, `fieldsets`, `orderings`, `validation`.
- `honeypot` defaults to `website`, or to the first of `homepage`, `url2` and `fax` that no field uses when a field is named `website`. A preview is derived from the fields.
- Operational settings are not code: `notify`, `origins`, `retentionDays`, `captcha`, `statuses`, `rateLimit`, `successRedirect`, `errorRedirect`. `defineForm` throws when it sees one. Editors change them in the Studio (Submissions → form settings), and agents with `update_form` / `PATCH /v1/projects/:projectId/forms/:type`.
- Unknown keys throw too.

`separe schema pull` writes form types back as `defineForm` calls.

```ts
defineForm({ name: 'contact', fields: [
  { name: 'email', type: 'email', required: true },
  { name: 'message', type: 'text', max: 5000 },
] })
// → { name: 'contact', type: 'document', title: 'Contact', icon: 'inbox',
//     visibility: 'private',
//     preview: { select: { title: 'email', subtitle: 'message' } },
//     fields: [
//       { name: 'email', type: 'email', title: 'Email', validation: { required: true } },
//       { name: 'message', type: 'text', title: 'Message', validation: { max: 5000 } },
//     ],
//     form: { enabled: true, honeypot: 'website' } }
```

## Schema changes and impact

Saving a schema (whole schema or one type) compares it with the current version and classifies each change:

**Breaking** kinds:

- Types: `type_removed`, `type_kind_changed`, `singleton_enabled`, `singleton_mode_changed`, `site_scoped_enabled`, `document_i18n_enabled`.
- Fields: `field_type_changed`, `field_required_added`, `min_tightened`, `max_tightened`, `regex_changed`, `unique_added`, `list_options_removed`, `reference_target_removed`, `member_type_removed`.
- Taxonomies and trees: `max_depth_tightened`, `leaf_only_enabled`, `tree_max_depth_tightened`.
- Rules: `custom_rules_changed` when the new rule set is non-empty, and `plugin_rules_changed` when the field has a plugin rule at the `error` level.

**Not breaking**:

- Types: `type_added`, `type_metadata_changed`, `type_options_changed`, `type_locked`, `type_unlocked`, `visibility_changed`, `form_changed`, `singleton_disabled`, `site_scoped_disabled`, `document_i18n_disabled`.
- Fields: `field_added`, `field_removed`, `field_required_removed`, `member_type_added`, `list_options_added`, `reference_target_added`, `localized_toggled`, `field_made_private`, `field_made_public`, `metadata_changed`, `field_settings_changed`, `fields_reordered`, `presentation_changed`.
- Taxonomies and trees: `taxonomy_enabled`, `taxonomy_disabled`, `hierarchy_enabled`, `hierarchy_disabled`, `max_depth_relaxed`, `leaf_only_disabled`, `tree_enabled`, `tree_disabled`, `tree_max_depth_relaxed`.
- Built-in fields and relations: `featured_image_enabled`, `featured_image_disabled`, `featured_image_changed`, `corrections_enabled`, `corrections_disabled`, `corrections_changed`, `editor_enabled`, `editor_disabled`, `editor_changed`, `inverse_added`, `inverse_removed`, `inverse_renamed`.

Notes on some kinds:

- **`field_type_changed`**: not breaking when the old or the new type is `rollup` or `formula`, which store nothing.
- **`field_required_added`**: `required: true` at the `error` level. A conditional `required`, or one at the `warning` level, is a `field_settings_changed`.
- **`min_tightened`**, **`max_tightened`**: also when a bound is set for the first time. **`list_options_removed`**: also when a field gets its first `options.list`.
- **`field_removed`**: the data is kept and becomes `unknown_field`. A removed field that still holds values adds the warning `fields_removed_with_data`, with counts.
- **`field_settings_changed`**: any other setting of the field: `options`, `initialValue`, `hidden`, `readOnly`, `group`, `fieldset`, `width`, conditions. It is listed only when the field has no other change.
- **`fields_reordered`**: the same fields of a type, an object or a list item in another order. The path is the type or the field that holds them. The form shows the fields in that order.
- **`type_metadata_changed`**: title, description, icon, preview, presets, orderings, groups, fieldsets, `ai`, `translationSync` or `profile`.
- **`visibility_changed`**: `visibility` or `perDocumentVisibility`.
- **`field_made_private`**, **`field_made_public`**: a top-level field became [private or public](fields.md#private-fields): its own `visibility`, or that of its group or fieldset. Never breaking: the stored values stay; who reads them changes.
- **`type_options_changed`**: the type's `options`: `dates`, `schedule`, and plugin keys such as [`og`](../share-images.md#type-options), [`seo`](../../guides/seo.md#which-types-get-seo) or `aiAssist`.
- **`type_locked`**, **`type_unlocked`**: `options.locked` was turned on or off. Listed with `type_options_changed`.
- **`presentation_changed`**: page builder preview or presets.
- **`featured_image_*`**: the type's featured image was turned on, off or moved to another field. A built-in field that is added or removed also shows as `field_added` or `field_removed`. `required` shows as `field_required_added`.

The response lists the changes, and an **impact report** per affected type. The report is computed by validating every existing document (drafts included, all datasets) against the new schema:

```json
{
  "version": 2,
  "saved": false,
  "changes": [{ "kind": "field_required_added", "path": "category.description", "breaking": true }],
  "breaking": true,
  "impact": { "category": { "documents": 2, "wouldFail": 2, "sample": ["guides", "news"] } },
  "forceRequired": true,
  "warnings": []
}
```

- `dryRun` always returns the report and saves nothing. `forceRequired` tells you whether saving will need `force`.
- `force` is needed **only** when a breaking change would make at least one existing document invalid.
  - Without it, the save returns `409 schema_breaking_change` with the report in `details`.
  - Resend with `force: true` to apply it. The result carries the warning `breaking_change_forced`.
- A breaking change that makes no existing document fail is saved **without** `force`. It returns the warning `{ "code": "breaking_change_saved", "message": "…", "paths": ["category.description"] }`. Website code that reads the changed fields may still need an update.
- These follow the same rule: `separe schema deploy` (`POST /v1/projects/:projectId/schema/deploy`) and, on a project whose schema is edited live, the API, the MCP tools (`upsert_type`, `delete_type`, `add_field_member`; the whole schema with `call_api` `PUT …/schema`) and the Studio. While the schema is owned by code, the live paths answer `409 schema_managed_in_code`.
- After a save, every document is re-validated in the background, and the results feed `GET /p/:projectId/v1/data/issues/:dataset`. Documents are never rewritten. Fix them with patches.
  - The same happens after an import, a restore or a promotion.
  - A project with more than 500 documents is checked in small steps, so the server keeps answering requests meanwhile. Until the pass is done with a dataset, its issues report has `validating` (`{ done, total }` for a caller who reads the whole dataset, otherwise `true`), and the documents the pass has not reached keep their previous result.
  - A pass the server could not finish (it stopped or crashed) runs again when the server starts.
- A changed field name is a removed field and an added one. To rename a field and move its values in every document, use the MCP tool `rename_field` or `POST /v1/projects/:projectId/migrate/rename-field`. See [Content modeling](../../guides/content-modeling/deploying.md#evolving-a-schema).

Warnings:

- **`type_locks_off`**: the schema locks types (`options.locked`), but the **Type locks** module is off for the project, so they are not locked. `paths` lists the types. The save still happens.
- **`structure_references_unknown_type`**: the stored Structure has items that name a document type the new schema does not have. `paths` lists them, for example `items[4].children[1].type`.
  - The save still happens, and Content skips those items.
  - Fix `structure` in `separe.config.ts` and deploy, or reset the Structure ([Structure › Problems and stale items](../../guides/structure.md#problems-and-stale-items)).
  - A deploy that carries its own `structure` leaves this warning out.

## Schema versions

Every save creates a version.

- `GET /v1/projects/:projectId/schema/versions` lists them, newest first, with the change list and author.
- `GET /v1/projects/:projectId/schema/versions/:version` returns one version, with its full definition in `schema`.
- MCP: `get_schema { format: "versions" }`, `get_schema { version }`.

```bash
curl "$SEPARE/v1/projects/$PROJECT/schema/versions/3" -H "Authorization: Bearer $TOKEN"
# { "version": 3, "author": "usr_…", "createdAt": "…", "changes": [ … ], "schema": { "types": [ … ] } }
```

## JSON Schema export

`GET /v1/projects/:projectId/schema/json-schema` describes the stored documents as [JSON Schema 2020-12](https://json-schema.org/draft/2020-12). Use it for validators, form generators and code generators outside Separe.

- The root is `oneOf` the document types. Every document and object type is under `$defs`.
- Taxonomies are expanded first (like [typegen](../cli/content.md#typegen)), so the schema matches what queries return.
- Localized fields are objects keyed by locale.
- Rules map to JSON Schema keywords:
  - `required` → `required`;
  - `min`/`max`/`length` → `minLength`/`maxLength`/`minimum`/`maximum`/`minItems`/`maxItems`;
  - `integer` → `integer`;
  - `options.list` (on strings, numbers and arrays of strings) → `enum`.
- Shared shapes have their own definitions: `separe.reference`, `separe.slug`, `separe.image`, `separe.file`, `separe.video`, `separe.audio`, `separe.gallery`, `separe.code`, `separe.table`, `separe.geopoint`, `separe.countryCode`, `separe.link`, `separe.embed`, `separe.userRef`, `separe.block` (Portable Text). Map fields with `options.geometry` use `separe.geojsonPoint`, `separe.geojsonMultiPoint`, `separe.geojsonLineString` and `separe.geojsonPolygon`.

`?type=post` returns the schema of one type (`$ref` to it), with only the definitions that type reaches.

The export is descriptive. Custom `expr` rules, uniqueness, reference targets and conditional fields are not expressed, and Separe's own validation stays the authority.

```bash
curl "$SEPARE/v1/projects/$PROJECT/schema/json-schema?type=post" \
  -H "Authorization: Bearer $TOKEN"

# the same from the CLI
npx separe schema pull --format json-schema --out schema.json
```

MCP: `get_schema` with `format: "json-schema"` (and optionally `type`).
