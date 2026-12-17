---
updated: 2026-12-17
---

# Schema: fields, conditions and validation

Every key of a field definition, conditional fields, validation rules and localized fields.

The top level of a schema and the index of every key and field type are on the [Schema reference](../schema.md).

**On this page**

- [Field definition](#field-definition)
- [Conditional fields](#conditional-fields)
- [Validation rules](#validation-rules)
- [Localization](#localization)

## Field definition

- **`name`** (string): The field name ([Naming rules](checks-and-changes.md#naming-rules)). It never starts with `_`: system fields own that prefix.
- **`type`** (string): A [field type](field-types.md#field-types) or the name of an object type in the schema.
- **`title`** (string): Label. Defaults to the humanized name (`publishedAt` → "Published At").
- **`description`** (string): Help text for editors and agents.
- **`group`** (string | string[]): The tab (a group in the type's `groups`) the field shows on, or a list of tabs. A field on several tabs shows on each of them with one value. See [Editor layout](types.md#editor-layout-width-fieldsets-tabs).
- **`visibility`** (`"public"` | `"private"`): `"private"` keeps the value away from websites and readers without `content:private-fields`. Top-level fields of document types only. See [Private fields](#private-fields).
- **`hidden`** (`true` | `Condition`): `true`: never shown in the Studio; the value is kept and still validated. A condition: hidden, and not validated, while it holds. See [Conditional fields](#conditional-fields).
- **`readOnly`** (`true` | `Condition`): Shown but not editable in the Studio, always or while the condition holds.
- **`deprecated`** (`{ reason }`): Values produce a `deprecated_field` warning with the reason.
- **`initialValue`** (any): Applied by the create action (`sanity.action.document.create`) when the attribute is missing.
- **`localized`** (boolean): Stores one value per project locale. See [Localization](#localization).
- **`audience`** (`"public"` | `"members"` | `"private"`): Fields of the [profile type](field-types.md#profile-type) only: who reads the value. Default `members`.
- **`options`** (object): Type-specific options, listed per type in [Schema: field types](field-types.md#field-type-catalogue).
- **`validation`** (`Rule` | `(Rule | CustomRule)[]`): See [Validation rules](#validation-rules).
- **`fields`** (`FieldDef[]`): For `object`, `image` and `file`.
- **`of`** (`MemberDef[]`): For `array`: the allowed item types.
- **`to`** (`{ type }[]`): For `reference`: the allowed target document types.
- **`weak`** (boolean): For `reference`: a weak reference does not block unpublishing or deleting the target.
- **`allowPrivateRef`** (boolean): For `reference`: allows a strong reference from a public type to a private type. Anonymous readers get `null` when they follow it ([Access control](../../guides/access-control.md)).
- **`inverse`** (`{ name, title? }`): For references and bylines: shows the relation on the target types. See [Inverse](field-types.md#inverse).
- **`fieldset`** (string): A fieldset declared on the enclosing type or object.
- **`placeholder`** (string): Placeholder text in the input.
- **`multiple`** (boolean): `user` only: an array of members instead of one.
- **`min`, `max`** (whole numbers): `user` with `multiple` only: how many members the field holds. Other arrays count items with validation rules.
- **`people`** (boolean): the `mention` member only. See [Mentions and internal links](media-and-rich-text.md#mentions-and-internal-links).
- **`width`** (string): Editor grid width: `"1/4"`, `"1/3"`, `"1/2"`, `"2/3"`, `"3/4"` or `"full"` (the default).
- **`options.translate`** (string): what translation does with the field. See [Field translation settings](../../guides/localization.md#field-translation-settings).
  - `"translate"`: left for the translator and sent to translation jobs.
  - `"copy"`: copied into new translations, and kept in sync with `translationSync`.
  - `"ignore"`: neither. Use it for internal notes.
  - The default is `translate` for text-like fields and `copy` for the rest.
- **`options.search`** (`false` | `true` | `{ weight }`): how [full-text search](../../guides/search.md#weights-in-the-schema) indexes the field.
  - `{ "weight": 1–10 }`: indexed with this weight; fields inside an object or array inherit it.
  - `false`: not indexed, nor anything inside it.
  - `true`: indexed with the default weight. Slugs, URLs, emails, code and select values (a `string` with `options.list`) are only indexed this way.
  - Defaults: the type's title field 10, other top-level `string` fields 5, top-level `text` fields 2, rich text and nested fields 1.
  - On a `geopoint`, `options.search` is the address search box (geopoints are never indexed).
  - Meta-validation: a whole number from 1 to 10, and no other key than `weight`. A change rebuilds the project's search indexes (in place; a change to fields that hold no text does not).
  - Types with a `form` block (form submissions) are not indexed.

**Where settings live.** Keys that change the stored shape (`to`, `fields`, `of`, `weak`) sit on the field. Everything else sits in `options`. Item counts of arrays are validation rules (`"validation": { "min": 1, "max": 6 }`), not field keys.

A **member** (`of` entry) is a field definition without a required `name`. For object-like members, `name` becomes the item's `_type` and must be unique within the array. It is required for inline `object` members.

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block" },
  { "type": "image", "name": "inlineImage",
    "fields": [{ "name": "caption", "type": "string" }] },
  { "type": "object", "name": "callout",
    "fields": [{ "name": "text", "type": "text" }] }
] }
```

Page-builder arrays have a few more keys. See the [Page builder reference](../../guides/page-builder.md#reference).

- Object members may declare presentation keys for the Studio's section picker: `preview` (`{ image?, description?, category? }`) and `presets` (`[{ title, value, description?, image? }]`).
- A section with visual variants declares an ordinary `variant` string field, with `options.list` items `{ value, title?, image?, description? }`. The picker shows their images.
- Items may carry the system keys `_hidden`, `_visibleFrom` and `_visibleUntil`.

## Conditional fields

Three keys take `true` or a condition:

- `hidden`: the field is hidden while the condition holds.
- `readOnly`: the field is read-only while the condition holds.
- `validation.required`: the field is required while the condition holds.

`true` means always. Leave the key out (or set `false`) for never.

### Hide a field

Hide the button label unless the call to action is a button:

```json
{ "name": "ctaLabel", "type": "string",
  "hidden": { "any": [
    { "field": "hasCta", "op": "!=", "value": true },
    { "field": "ctaKind", "op": "!=", "value": "button" }
  ] } }
```

A field hidden by its condition is not validated: no `required`, no rules. Its value is kept, not deleted.

`hidden: true` is different. The field is never shown in the Studio, but agents and the API can still write it, and it is still validated.

### Lock a field

Make the notes read-only once someone locks them:

```json
{ "name": "notes", "type": "text", "readOnly": { "field": "locked", "op": "==", "value": true } }
```

The Studio applies `readOnly`. Agents and the API can still write the field.

### Require a field in some cases

Require a link only when a label is set:

```json
{ "name": "ctaLink", "type": "link",
  "validation": { "required": { "field": "ctaLabel", "op": "notEmpty" } } }
```

In an array of rules, put the condition on the rule that holds `required`. Its `level` and `message` apply as usual.

### Write a condition

A condition is one of:

- a rule: `{ "field": "hasCta", "op": "==", "value": true }`;
- `{ "all": [ … ] }`: every condition holds;
- `{ "any": [ … ] }`: at least one holds;
- `{ "not": … }`: the condition does not hold.

To turn a "show when" rule into `hidden`, flip it: `==` becomes `!=`, `in` becomes `notIn`, `empty` becomes `notEmpty`. Anything else goes in `{ "not": … }`:

```json
"hidden": { "not": { "field": "tags", "op": "contains", "value": "event" } }
```

| `op` | True when the field value … |
|---|---|
| `==`, `!=` | equals (an array value: contains) / does not |
| `>`, `>=`, `<`, `<=` | compares to `value` (numbers with numbers, strings such as dates with strings) |
| `in`, `notIn` | is one of the `value` array (an array value: any of them) / is not |
| `contains` | (array) includes `value`, (string) contains it |
| `empty`, `notEmpty` | is missing, `""`, `[]` or `{}` / is not |
| `matches` | (string) matches the regular expression `value` |

On the server, `matches` and the `regex` rule run with a time limit of 25 ms of CPU time. A pattern that takes longer on a value, such as `^(a+)+$` on a long string of `a`s followed by `!`, fails the write with [`regex_timeout`](../validation-codes.md#details) instead of stalling the server. Public form submissions are protected the same way.

`field` paths:

- a sibling name. `cta.kind` goes into a sibling object;
- `^.name` for a field of the parent object, and `^.^.name` higher;
- `/a.b` from the document root.

A condition cannot depend on its own field, and a sibling it names must exist.

References compare by `_ref`, slugs by `current`, and localized values by their default-locale value.

What uses the conditions:

- Validation skips a field while its `hidden` condition holds, and applies a conditional `required` only while it holds.
- Typegen makes fields with a `hidden` condition optional. A field with a conditional `required` is optional too.
- The agent digest marks fields `[hidden if …]` and `[*if …]` (required while it holds).
- The server and the Studio evaluate conditions with the same code, so they agree on every condition.

## Private fields

A private field keeps its value away from the website, anonymous readers, viewers and read tokens. The document stays public; only the field is private. Use it for internal data next to public content: a budget, a client contact, internal notes.

Mark a field, a group (tab) or a fieldset:

```ts
defineType({
  name: 'project',
  type: 'document',
  groups: [
    { name: 'caseStudy', title: 'Case study', default: true },
    { name: 'internal', title: 'Internal', visibility: 'private' },
  ],
  fieldsets: [{ name: 'contact', title: 'Client contact', visibility: 'private' }],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'caseStudy' }),
    defineField({ name: 'budget', type: 'number', group: 'internal' }),
    defineField({ name: 'contactEmail', type: 'email', fieldset: 'contact' }),
    defineField({ name: 'notes', type: 'text', visibility: 'private' }),
  ],
})
```

The rules:

- **A field is private** when its own `visibility` is `"private"`, when any of its groups is private, or when its fieldset is private.
- **A field cannot be more public than its group or fieldset.** `visibility: "public"` on a field in a private group fails meta-validation (`private_field_group`).
- **Top-level fields of document types only.** A private object field hides its whole value. Fields inside objects and arrays, fields of object types and reusable groups, and slugs (URLs are public) cannot be private (`private_field_place`). Computed fields (`inverse`, `rollup`, `formula`) cannot either.
- **Who reads them:** principals with the permission `content:private-fields`. The built-in roles owner, admin, developer, editor and contributor have it; viewer does not. A token's own permission list grants it; the website's read tokens (`content:read`) do not have it. See [Permissions](../permissions.md#private-fields).
- **For everyone else the field does not exist:** documents, queries (projections, `...`, filters, `order()`, `->`, `select()`, `coalesce()`), drafts and releases, search, history, webhooks without `includePrivate`, exports and the public schema. Live events leave out their names.
- **Writes without the permission:** leave the field out and its stored value is kept. Sending another value, or unsetting it, is refused with `403 private_field_forbidden`. A new document may bring private values (a form, an import).
- **Typegen** makes private fields optional and marks them in their comment. JSON Schema marks them `"x-separe-private": true` and never lists them as required.

How to use them step by step: [Private fields](../../guides/access-control/private-content.md#private-fields).

## Validation rules

`validation` is a single rule object, or an array mixing rule objects and custom rules. In an array, each entry can set its own `level` and `message`.

- **`required`** (`true` | `Condition`): Value must be present and non-empty, always or while the condition holds ([Conditional fields](#conditional-fields)).
- **`min`, `max`** (number | string): Lower and upper bound: characters (strings), items (arrays), value (numbers), date (date/datetime, compared as ISO strings).
- **`length`** (number): Exact length of a string or array.
- **`regex`** (string): JavaScript regular expression the string must match. The server runs it with a time limit (`regex_timeout`).
- **`regexName`** (string): Name used in the message ("Must match postal code").
- **`invert`** (boolean): With `regex`: the value must **not** match.
- **`integer`** (boolean): Numbers must be whole.
- **`unique`** (boolean): Scalars: unique across documents of the type in the dataset. Arrays: no repeated items (objects are compared without `_key`, like Sanity's `Rule.unique()`). Arrays of references are unique by default; `false` allows repeats. Slugs: `false` disables the default uniqueness.
- **`level`** (`"error"` | `"warning"`): Warnings never block a write or publish. Default `error`.
- **`message`** (string): Replaces the default message.

```json
"validation": [
  { "required": true, "max": 120 },
  { "max": 70, "level": "warning",
    "message": "Titles over 70 characters get truncated in search results" }
]
```

**Custom rules** are GROQ-lite expressions that must evaluate to `true`:

```json
{ "expr": "defined(@.page) != defined(@.externalUrl)",
  "message": "Set either page or externalUrl, not both", "level": "error" }
```

**Plugin rules** call a validator a plugin provides: `{ "plugin": "<plugin>.<validator>", "options"?, "level"?, "message"? }`. An unknown validator is refused at save time ([Plugin API: validators](../plugin-api/options-and-hooks.md#validators)).

| Placement | `@` is | `^` is | `^.^` is |
|---|---|---|---|
| A field's `validation` | the field value | the object that contains the field | the document |
| An array member's `validation` (`of` entry) | the item | the item | the document |
| A named object type's `validation` | the object | the document | – |
| A document type's `validation` | the document | – | – |

Rules run in this order per field: type and shape, then `required`, then constraints, then custom expressions. A value with the wrong type skips its constraints.

## Localization

A field with `"localized": true` stores one value per project locale:

```json
{ "title": { "en": "Hello world", "de": "Hallo Welt" } }
```

- Allowed keys are the ids of the project's languages (`settings.i18n.languages`). Other keys fail with `unknown_locale`.
- `required` applies to the default locale only. Other locales that are missing while some locale has a value produce `missing_translation` warnings.
- Any field can be localized except a field inside another localized field. Localizing a whole `array` of blocks gives each language its own rich text.
- In a document-level type (`"i18n": "document"`), `localized` has no effect. The document is in one language, so its fields hold one value each. This includes object types that are localized in field-level types, such as the SEO plugin's `seo`. Typegen types them inline with one value.
- Toggling `localized` is a safe change. A plain value in a localized field is read as the default-locale value (and vice versa) with a `localization_shape` warning, and the next write normalizes it.
- A localized slug with a localized source gets one generated slug per locale.
- Read localized values with `separe::locale(title, $lang)`, which falls back to the default locale. See [GROQ-lite](../groq-lite.md#functions). Per-locale fallback chains (`settings.i18n.fallbacks`) apply to `separe::locale()` too.

For one document per language instead, set `"i18n": "document"` on the type. See [Localization](../../guides/localization.md#document-level-translation).
