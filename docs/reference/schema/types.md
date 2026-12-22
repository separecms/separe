---
updated: 2026-12-20
---

# Schema: type definition

Every key of a document type or an object type: type options, `include`, the featured image, corrections, the document mode, the editor layout and the resolved schema.

The top level of a schema and the index of every key and field type are on the [Schema reference](../schema.md).

**On this page**

- [Type definition](#type-definition)
- [Editor layout: width, fieldsets, tabs](#editor-layout-width-fieldsets-tabs)
- [The resolved schema](#the-resolved-schema)

## Type definition

| Key | Type | Applies to |
|---|---|---|
| `name` | string | both |
| `type` | `"document"` \| `"object"` | both |
| `title` | string | both |
| `description` | string | both |
| `icon` | string | both |
| `groups` | array | both |
| `fieldsets` | array | both |
| `fields` | `FieldDef[]` | both |
| `preview` | object | both |
| `presets` | array | object |
| `validation` | `CustomRule[]` | both |
| `singleton` | `true` \| `"perSite"` | document |
| `siteScoped` | boolean | document |
| `i18n` | `"field"` \| `"document"` | document |
| `translationSync` | boolean | document |
| `orderings` | array | document |
| `visibility` | `"public"` \| `"private"` | document |
| `include` | array | document ([Include](#include)) |
| `perDocumentVisibility` | boolean | document |
| `taxonomy` | object | document |
| `tree` | object | document |
| `featuredImage` | `true` \| string \| object | document |
| `ai` | object | document |
| `editor` | object | document |
| `options` | object | document |
| `form` | object | document (private) |
| `profile` | `true` | object (one per schema) |
| `palette` | `false` \| object | object |

Keys of every type:

- **`name`**: the type name ([Naming rules](checks-and-changes.md#naming-rules)). It becomes the `_type` of documents and objects.
- **`type`**: a document type is stored as top-level documents. An object type is a reusable shape used as a field type.
- **`title`**: display name in the Studio.
- **`description`**: shown to editors **and** embedded in MCP tool descriptions and `llms.txt`. Write it for both audiences.
- **`icon`**: icon name for the Studio navigation (`settings`, `user`, `tag`, `edit`, `file`, …).
- **`groups`**: `{ name, title, default?, visibility? }[]`. Field groups, shown as tabs in the editor. A field joins one or several with `group`. `visibility: "private"` makes every field in the group [private](fields.md#private-fields) (document types only).
- **`fieldsets`**: `{ name, title, description?, collapsible?, collapsed?, columns?, visibility? }[]`. Collapsible sections in the editor. Fields join one with `fieldset`. `name` follows the field name rule, `title` is required and `columns` is 1 to 4. `visibility: "private"` makes every field in it [private](fields.md#private-fields). See [Editor layout](#editor-layout-width-fieldsets-tabs).
- **`fields`**: the fields. Required, and may be empty for documents.
- **`preview`**: `{ select: { title, subtitle?, media? } }`. GROQ-lite expressions evaluated against the document to build list rows and reference cards. On an object type it also takes `image`, `description` and `category` for the page builder's section picker, and `presets` holds the picker's presets ([Page builder reference](../../guides/page-builder.md#reference)).
- **`validation`**: document-level custom rules. `@` is the document.

Keys of document types:

- **`singleton`**:
  - `true`: exactly one document per dataset, with `_id` equal to the type name.
  - `"perSite"`: one per site, with ids `<type>--<siteId>`.
- **`siteScoped`**: documents carry `_sites: string[]` (project site ids). See [Multisite](../../guides/multisite.md).
- **`i18n`**: `"document"` means one document per language, with `_lang` and `_translationOf`. The default is `"field"`: use `localized` fields. See [Localization](../../guides/localization.md#document-level-translation).
- **`translationSync`**: with `"i18n": "document"`, fields whose translate mode is `copy` stay equal to the source document in every translation on save. A translation keeps its own value for the fields listed in its `_syncUnlinked`. See [Translation sync](../../guides/localization.md#translation-sync).
- **`orderings`**: `{ name, title, by: { field, direction }[] }[]`. Sort options offered in the document list.
- **`visibility`**: `"private"` documents are never returned to anonymous readers. Default `"public"`. See [Private types](../../guides/access-control/private-content.md#private-types).
- **`perDocumentVisibility`**: `true` lets each document be public or private (system field `_visibility`). `visibility` becomes the default of its documents. With `tree`, a page without its own setting inherits from its parent pages. Not on form types. See [Private documents](../../guides/access-control/private-content.md#private-documents).
- **`ai`**: `{ requireHumanReview: true }`. A version an AI agent wrote or changed is published only after a person reviewed it; every publish path answers `409 human_review_required` until then. See [AI disclosure and human review](../../guides/ai-disclosure.md#require-a-persons-review).
- **`taxonomy`**: `{ hierarchical?, maxDepth? }`. Makes the type a taxonomy. See [Taxonomies](../../guides/taxonomies.md).
  - Its documents are terms with the built-in fields `title`, `slug`, `code`, `description`, `parent` (hierarchical only) and `order`.
  - References to it accept a term id, slug or code.
  - `maxDepth` needs `hierarchical`.
- **`tree`**: `{ maxDepth?, orderable? }`. Makes the type a page tree, for knowledge bases, docs and handbooks. See [Knowledge base](../../guides/knowledge-base.md).
  - Its documents get the built-in field `parent` (a reference to the same type) and, unless `orderable: false`, a hidden `order`.
  - Cycles and `maxDepth` (1–20) are validated (`tree_cycle`, `tree_max_depth`).
  - A page with child pages cannot be deleted until they move (`409 page_has_children`).
  - Not allowed with `taxonomy` or `singleton`.
  - With `i18n: "document"`, each language has its own tree: `parent` points at a page in the same language (`tree_parent_language`), and `parent` and `order` have the translate mode `ignore`. See [Translatable page trees](../../guides/knowledge-base.md#translatable-page-trees).
- **`include`**: reusable groups whose fields are spread into the type. See [Include](#include).
- **`featuredImage`**: the document's presentation image. See [Featured image](#featured-image).
- **`editor`**: `{ mode?, title?, body?, lead?, image?, panels?, properties?, icon?, cover?, mentions? }`. How the Studio edits the documents: a form (the default), an article with a writing canvas and a sidebar ([Article layout and panels](#article-layout-and-panels)) or a Notion-style page ([Document mode](#document-mode)).
- **`options`**: publishing options and plugin options. See [Type options](#type-options).
- **`form`** (private types): makes the private type a public form. Write it with [`defineForm`](checks-and-changes.md#forms-in-code-defineform).
  - Shape: `{ enabled, fields?, honeypot?, maxFileMb?, accept?, maxFiles?, publishOnSubmit?, requireToken?, studioCreate? }`.
  - `studioCreate: true` lets project admins add a submission by hand in the Studio ([Add a submission by hand](../../guides/forms/submissions.md#add-a-submission-by-hand)).
  - Operational settings (notifications, origins, retention, captcha, statuses, rate limit, redirects) are not schema. They are per-form settings. See [Forms](../../guides/forms.md#form-options).

```json
{
  "name": "post",
  "type": "document",
  "title": "Blog post",
  "description": "A news or blog article. Friendly, concise tone.",
  "icon": "edit",
  "groups": [
    { "name": "content", "title": "Content", "default": true },
    { "name": "seo", "title": "SEO" }
  ],
  "preview": { "select": {
    "title": "separe::locale(title, 'en')", "subtitle": "author->name", "media": "mainImage"
  } },
  "orderings": [
    { "name": "newest", "title": "Newest",
      "by": [{ "field": "publishedAt", "direction": "desc" }] }
  ],
  "fields": [
    { "name": "title", "type": "string", "group": "content",
      "validation": { "required": true } }
  ]
}
```

Keys of object types:

- **`presets`**: the section picker's presets of a page builder section ([Page builder reference](../../guides/page-builder.md#reference)).
- **`profile`**: `true` marks the one object type that holds the custom profile fields. See [Profile type](field-types.md#profile-type).
- **`palette`**: how the type builder offers the type under **Add a field**. It changes nothing in stored content or in the editor.
  - `false`: the type is not offered. Use it for a part of another type.
  - `{ description?, keywords?, tab?, singleton? }`: its line in the list, more search words, the title of the tab its field goes to (made when the type has none), and `singleton: true` for a type that belongs on a singleton such as the site settings.

### Type options

`options` on a document type holds its publishing options: the dates the publish action maintains, scheduling, comments, feeds, the byline, an embargo, a lock and a corrections log.

```json
{
  "name": "post",
  "type": "document",
  "options": { "dates": { "published": "publishedAt", "updated": "updatedAt" }, "schedule": true },
  "fields": [
    { "name": "title", "type": "string" },
    { "name": "publishedAt", "type": "datetime", "validation": { "required": true } },
    { "name": "updatedAt", "type": "datetime" }
  ]
}
```

- **`dates.published`** (a field name): a top-level `date` or `datetime` field, not localized.
  - When a document is **published** and the field is empty, the server sets it to the publish time. For `date` fields, that is the UTC day.
  - A value that is set is never overwritten, so a back-dated or hand-set date stays.
  - A draft may leave it empty even when the field is `required`. The publish fills it before the published document is validated.
- **`dates.updated`** (a field name): a top-level `datetime` field, not localized.
  - It is set to the publish time on **every** publish, unless the publish is a minor change. A minor change is `minorChange: true` on the [publish action](../mutations-and-actions.md#actions) or the MCP `publish` tool, or **Minor change** in the Studio.
  - It stays editable by hand.
- **`dates.planned`** (a field name): a top-level `date` or `datetime` field, not localized, and not the same field as `dates.published` or `dates.updated`.
  - It holds when a draft is planned or due. The [publishing calendar](../../guides/calendar.md#the-planned-date-of-a-draft) shows the draft on that day and changes the value when the entry moves.
  - Publishing leaves it alone.
  - Without it (or while it is empty), a draft that was never published uses its `dates.published` value as its planned date.
- **`schedule`** (boolean, default `true`): `false` turns single-document scheduling off for the type.
  - The Studio hides **Schedule…** and never turns Publish into Schedule.
  - `POST /schedules/:dataset` and the MCP `schedule_document` tool answer `422 scheduling_disabled`.
  - Releases are not affected.
- **`comments`** (boolean, default `true`): `false` turns off the private [comment threads](../../guides/comments.md) of the type's documents. In the Studio: **Schema** › the type › **Settings › Comments**.
  - It needs the `comments` module ([Optional modules](../../self-hosting/modules.md)). While the module is off, the option stays and nothing shows.
  - With `false`, the comment routes and tools answer `422 comments_not_enabled`. Turning comments off later keeps the comments; they show again when they are on.
  - Form types never have comments (submissions have internal notes in Submissions), and `true` on one is refused.
  - Comments are stored outside the content. They never reach GROQ, history, exports or websites, so typegen adds nothing for them.
- **`embargo`** (a field name): a top-level `datetime` field, not localized, and not `dates.updated`. A document whose value there lies in the future cannot be published before that time. Every publish path answers `409 embargoed`; a publish scheduled at or after it passes. An empty value means no embargo. Not on form types. In the Studio: **Schema** › the type › **Settings › Publishing › Embargo: cannot be published before**. See [Embargoes](../../guides/drafts-and-publishing.md#embargoes).

  ```json
  { "name": "pressRelease", "type": "document",
    "options": { "embargo": "embargoUntil" },
    "fields": [{ "name": "embargoUntil", "type": "datetime" }] }
  ```

  Meta-validation issues carry a code: `invalid_embargo` (not a field name), `embargo_field_missing`, `embargo_field_type` (not a `datetime` field), `embargo_field_localized`, `embargo_is_updated_date` and `embargo_on_form`.

- **`feed`** (`true`, `false` or an object, default: no feed): the type's [feed](../../guides/feeds.md) (the `feeds` module).
  - `true` gives the type a feed with the defaults.
  - An object gives it one with these values: `limit` (items, 1 to 100, default 20), `fullContent` (the full text as HTML, default `false`), `title`, `description`, and `enabled: false` to set the values without switching it on.
  - `fields` names the fields of an item: `title`, `summary` (a dotted path such as `seo.description` works), `content`, `image`, `author`, `categories` (a list) and `published`, `updated`. Without it, Separe picks them by name ([What an item carries](../../guides/feeds.md#what-an-item-carries)).
  - `false` locks the type off: **Settings › Feeds** shows its switch disabled, and switching it on over the API or MCP is `409 feed_locked`.
  - **Settings › Feeds** may change every other value; a site's override comes before it ([Which types have a feed](../../guides/feeds.md#which-types-have-a-feed)). Private types never have a feed.

  ```json
  { "name": "post", "type": "document",
    "options": { "feed": { "limit": 30, "fullContent": true, "fields": { "summary": "teaser" } } },
    "fields": [] }
  ```

- **`customFeeds`** (a list, at most 20): the type's [custom feeds](../../guides/custom-feeds.md), XML, JSON or CSV with the elements or columns you name.
  - Each is `{ name, fields: [{ name, path | value, html? }], formats?, title?, description?, limit?, xml?, csv?, enabled? }`. `name` is the file name (`/feeds/<name>.csv`), unique in the project.
  - `path` is a [field path](../../guides/custom-feeds.md#field-paths) of the type: `title`, `price.amount`, `gallery[]`, `author->name`, `_url`.
  - On by default. **Settings › Feeds** may change `enabled`, `title`, `description`, `limit` and `formats`; the fields, `xml` and `csv` are the schema's alone.
  - `options.feed: false` locks them off too. Private types cannot have one.

  ```json
  { "name": "product", "type": "document",
    "options": { "customFeeds": [{
      "name": "products", "formats": ["csv"],
      "fields": [{ "name": "sku", "path": "sku" }, { "name": "price", "path": "price.amount" }]
    }] },
    "fields": [] }
  ```

- **`byline`** (a field name): the type's authorship field, the people SEO, GEO, feeds and author archives read ([byline](field-types.md#byline)).
  - It names a top-level `byline` field, or a `reference` (or an array of references) whose people are all authors. Not a localized field.
  - Without it, the type's first `byline` field is its byline. Without one, a reference named `author` or `authors` holds the authors.
  - Meta-validation: `byline_field_unknown` (no such top-level field), `byline_field_type` (not a byline or a reference), `byline_field_localized`.
  - In the Studio: **Schema** › the type › **Settings › Publishing › Authors**. **Automatic** leaves the option out; the line under it names the field Automatic resolves to.

  ```json
  { "name": "story", "type": "document",
    "options": { "byline": "credits" },
    "fields": [{ "name": "credits", "type": "byline", "to": [{ "type": "author" }] }] }
  ```

The dates are maintained by every publish: the Studio, the [actions API](../mutations-and-actions.md#actions), the MCP `publish` tool, scheduled publishes and [release](../../guides/releases.md) publishes. Writing a published id directly with `mutate` stores what you send.

`_createdAt` and `_updatedAt` stay the read-only system timestamps. See [Publishing dates](../../guides/drafts-and-publishing.md#publishing-dates).

Meta-validation of the options:

- `dates`, `schedule`, `comments`, `feed`, `customFeeds`, `byline`, `embargo` and `locked` apply to document types only.
- Each field named in `dates` exists on the type with the right field type and is not localized. `published`, `updated` and `planned` are different fields.
- `schedule`, `comments` and `locked` are `true` or `false`.
- `feed` is `true`, `false` or an object with the keys above, whose `fields` name fields of the type.
- `customFeeds`: each path is checked against the schema, and a path into a private type is refused. Each name is checked in every format the feed serves (XML names and namespace prefixes, JSON keys that collide). Feed names are unique across the schema.

`get_schema` shows the options in its compact form as `[dates: published=…, updated=…]`, `[no scheduling]`, `[embargo: …]` and `[no comments]`.

Other keys in `options` belong to plugins, which check them at save time ([type options](../plugin-api/options-and-hooks.md#type-options)). The built-in ones:

- **`locked`** (boolean): `true` locks the type. Every write to its documents is refused for everyone (`409 document_type_locked`); reads keep working.
  - A project admin can unlock it in the Studio or with `PUT …/type-locks/:type`, also for a while.
  - Document types only, not form types.
  - See [Locked types](../../guides/content-modeling/deploying.md#locked-types).
- **`corrections`** (`true` or `{ field }`): a built-in list of dated notes for readers. See [Corrections](#corrections).
- **`seo`**: whether the [SEO plugin](../../guides/seo.md#which-types-get-seo) applies to the type, over the admin's list: `false`, `true` or `{ sitemap: false | { priority, changefreq } }`. A private type cannot take it.
- **`og`**: the generated share card of the [Share images](../share-images.md#type-options) plugin: `false`, `true` or `{ template, title, subtitle, eyebrow, image, alt, theme, prefer }`. A private type takes only `false`.

  ```ts
  defineType({
    name: 'post', type: 'document',
    options: { og: { template: 'split', eyebrow: 'category->title' } },
    fields: [/* … */],
  })
  ```

A change to `options` is the schema change `type_options_changed`, so a deploy saves it.

### Include

`include` spreads the fields of reusable groups (object types) into a document type. The fields become the type's own top-level fields, after the fields it declares itself.

```ts
defineType({ name: 'seoFields', type: 'object', fields: [
  defineField({ name: 'metaTitle', type: 'string' }),
  defineField({ name: 'metaDescription', type: 'text' }),
] })

defineType({ name: 'post', type: 'document',
  groups: [{ name: 'seo', title: 'SEO' }],
  include: ['seoFields'],   // or: [{ type: 'seoFields', group: 'seo' }], or group: ['seo', 'content']
  fields: [defineField({ name: 'title', type: 'string' })],
})
```

A `post` document then holds `title`, `metaTitle` and `metaDescription`. Compare a field of the group's type (`{ name: 'seo', type: 'seoFields' }`), whose values nest under the field (`seo.metaTitle`).

**An entry** is one of:

- the name of an object type;
- `{ type, group?, fieldset? }`: `group` (one tab or a list of tabs) and `fieldset` name where all of the group's fields show in the including type.

**What the server does**

- The stored type keeps `include` and its own `fields`. The resolved type (`GET …/schema/types/:name`, the Studio, validation, GROQ, typegen, the JSON Schema export) carries the group's fields.
- A change to the group reaches every type that includes it. The dry run of the group shows it as `field_added`, `field_removed` and so on for each including type, with the impact on its documents.
- Taking a group out of `include` removes its fields from the type. Values stay in the documents; the save warns with `fields_removed_with_data`.
- `rename_field` on the group moves the values in every including type.
- The `group` and `fieldset` a field has inside the object type are not carried over: they name tabs of the object type, not of the document type.

**Rules** (`422 invalid_schema`)

- Document types only, and not taxonomies. An object type uses another object type as a field.
- Each entry names an object type of the schema, once.
- A field name comes from one place: the type's own fields, one included group, or a built-in field (`featuredImage`, a tree's `parent` and `order`, a page's `icon` and `cover`, the corrections log).
- `group` and `fieldset` must be declared on the including type. A list of groups names each once.
- `featuredImage`, `options.dates` and conditions of the type's own fields name the type's own fields, not the fields of an included group.

### Featured image

`featuredImage` on a document type gives each document one presentation image.

Turn it on with a built-in field:

```ts
defineType({ name: 'page', type: 'document', featuredImage: true, fields: [/* … */] })
```

Or mark an image field the type already has:

```ts
defineType({
  name: 'post', type: 'document', featuredImage: 'mainImage',
  fields: [/* …, */ defineField({ name: 'mainImage', type: 'image' })],
})
```

The three forms:

- **`true`**: adds a built-in top-level image field `featuredImage`, with a focal point (`options.hotspot`) and an `alt` text field.
- **`"<field>"`**: marks an existing top-level image field. It must not be localized.
- **`{ field?, required?, title? }`**:
  - `field` names your image field. Leave it out for the built-in one.
  - `required: true` makes the image required to publish (the usual `required` code).
  - `title` is the field's label in the Studio, for example `"Hero image"`.

What it does:

- **Studio**: the editor shows the image at the top of the form, or in the sidebar of the [article layout](#article-layout-and-panels). Lists, reference chips and the ⌘K palette show it as the document's media, unless `preview.select.media` names something else.
- **SEO**: the SEO plugin uses it as the share image after `seo.ogImage` and a [generated share card](../../guides/share-images.md), and before the name heuristics. See [The share image](../../guides/seo.md#the-share-image).
- **Agents**: `get_schema` marks the type `[featured image: <field>]`, and the MCP instructions and `llms.txt` explain it.
- **Data**: the value is an ordinary image value. Query it like any field:

  ```groq
  *[_type == "page"]{
    title,
    "image": featuredImage.asset->url,
    "alt": separe::imageAlt(featuredImage)
  }
  ```

Turning it off keeps the stored values. The built-in field becomes `unknown_field` data, as when you remove any field.

### Corrections

`options.corrections` on a document type gives each document a corrections and updates log: dated notes that tell readers what changed after publishing. The guide: [Corrections and updates](../../guides/drafts-and-publishing.md#corrections-and-updates).

```ts
defineType({ name: 'post', type: 'document', options: { corrections: true }, fields: [/* … */] })
```

The forms:

- **`true`**: adds a built-in top-level array field `corrections`.
- **`{ field }`**: the same, under the name in `field`, for example `{ field: 'changes' }`.
- **`false`** or left out: no log.

**The `correction` item.** The field is an array of `correction` objects, newest first:

```json
{
  "_key": "k3v9", "_type": "correction",
  "date": "2026-11-02T14:30:00.000Z", "kind": "correction",
  "text": "An earlier version of this post gave the wrong launch date."
}
```

- `date`: a `datetime`, required.
- `kind`: `correction`, `update` or `clarification`, required.
- `text`: a `text`, required, at most 500 characters.

**What the server does**

- The resolved type carries the field after the type's own fields, in the default tab when the type has tabs, and `options.corrections` as `{ field }`. Typegen and the JSON Schema export include it.
- The field's translate mode is `ignore`: each translation of a document-level i18n type keeps its own log. In a type with field-level translation the log is one list for every language.
- Turning it on is the schema change `corrections_enabled` with a `field_added` (not breaking). Turning it off is `corrections_disabled`: the stored notes stay and become `unknown_field` data.
- `get_schema` lists the types under *Corrections logs*. The action `separe.action.document.correction` and the MCP tool `add_correction` add a note ([Mutations and actions](../mutations-and-actions.md#separe-actions)).

**Rules** (`422 invalid_schema`, each issue with a `code` and a `hint`)

- `invalid_type_option`: not `true`, `false` or `{ field }`; on an object type or a form type.
- `invalid_field_name`: `field` is not a field name.
- `duplicate_field_name`: the type already has a field of that name.

### Document mode

`editor` on a document type makes its documents Notion-style pages. The guide is [Notion-style pages](../../guides/notion-style-pages.md).

```ts
defineType({
  name: 'note', type: 'document', tree: { maxDepth: 6 },
  editor: {
    mode: 'document', title: 'title', body: 'body',
    properties: ['status', 'owner'], icon: true, cover: true,
  },
  fields: [/* title, status, owner, body … */],
})
```

The keys:

- **`mode`**: `"document"` (the page editor), `"article"` (the writing canvas, [Article layout and panels](#article-layout-and-panels)) or `"form"` (the default form).
- **`title`**: a top-level `string` field. Default: the field named `title`. Required in document mode.
- **`body`**: a top-level Portable Text field (`array` with a `block` member). Default: the first one, or none.
- **`properties`**: top-level field names shown as properties, in order. Default: every other visible field. Not the title, the body, a hidden field or a built-in field.
- **`icon`**: `true` adds the built-in `icon` field: a `string` with `options.emoji: true`, at most 32 characters.
- **`cover`**: `true` adds the built-in `cover` field: an `image` with `options.hotspot`.
- **`mentions`**: lets the body mention and link documents and people ([Mentions and internal links](media-and-rich-text.md#mentions-and-internal-links)).
  - `true` adds the `mention` member and `options.links.internal` to the body's `block` member. The targets are every document type except form submission types and singletons.
  - `{ "to": [{ "type": "post" }] }` names the target types instead.
  - People can be mentioned in a `mode: "document"` body by default: the `mention` member gets `people: true`. `{ "people": false }` or `false` turns that off. `{ "people": true }` alone allows people only.
  - The resolved option carries `people`.

Meta-validation (`invalid_schema`, paths under `types[i].editor`):

- Document types only, and not with `singleton`, `taxonomy` or `form`.
- Unknown keys, a `mode` other than `form`, `article` or `document`, and non-boolean flags are refused.
- `title`, `body` and `properties` must name top-level fields of the right kind. Each property is listed once.
- With a flag on, an own field of the same name (`icon`, `cover`) is refused.
- `mentions` needs `mode: "document"` or `"article"` and a body, and the body's `block` member may not declare a `mention` member of its own.
- `properties` may list the [inverse fields](field-types.md#inverse) other types show on this type.

The built-in fields come after the type's own fields (and after a tree's `parent` and `order`). With `i18n: "document"` they have the translate mode `copy`; otherwise `ignore`.

In the [resolved schema](#the-resolved-schema), `editor` has every key with its default resolved:

```json
{ "mode": "document", "title": "title", "body": "body", "properties": ["status", "owner"],
  "icon": true, "cover": true, "noteProperties": false, "mentions": false }
```

- `title` and `body` are `null` when the type has none.
- `noteProperties` is the built-in note type's own properties. A project's schema cannot set it.
- `mentions` is `true` or `false`. The body's `block` member carries the targets.

Every property is a field of the type ([Properties](../../guides/notion-style-pages.md#properties)).

`get_schema` marks the type `[document-mode]`. Schema changes: `editor_enabled`, `editor_disabled` and `editor_changed`, never breaking. The built-in fields show as `field_added` and `field_removed`.

### Article layout and panels

`editor.mode: "article"` edits a document like an article in a writing tool. The title is a large heading, the lead sits under it, and the text fills a reading column. The other fields go into panels: titled groups of fields that fold, in a sidebar or below the article. `panels` works in the default form too. The guide is [Article layout and sidebar](../../guides/studio/editor.md#article-layout-and-sidebar).

```ts
defineType({
  name: 'post', type: 'document', featuredImage: 'mainImage',
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  editor: {
    mode: 'article', title: 'title', lead: 'excerpt', body: 'body', image: 'mainImage',
    panels: [
      { name: 'post', title: 'Post', fields: ['slug', 'plannedFor', 'updatedAt'] },
      { name: 'organize', title: 'Categories and tags', fields: ['categories', 'tags'] },
      { name: 'seo', title: 'SEO and sharing', position: 'below', group: 'content', fields: ['seo'], collapsed: true },
    ],
  },
  fields: [/* title, slug, excerpt, body, mainImage, categories, tags, seo … */],
})
```

The keys of the article layout:

- **`title`**: a top-level `string` field: the large heading. Default: the field named `title`. Required in article mode.
- **`body`**: a top-level Portable Text field: the text. Default: the first one. Required in article mode.
- **`lead`**: a top-level `string` or `text` field shown under the title. Default: none. `null` means none.
- **`image`**: a top-level `image` field shown at the top of the sidebar. Default: the [featured image](#featured-image). `null` means none.
- **`mentions`**: as in [Document mode](#document-mode). People are mentioned only with `{ "people": true }`.

A panel is `{ name, title?, position?, group?, fields, collapsed?, description? }`:

- **`name`**: a letter, then letters, digits, `_` or `-`. Unique in the type.
- **`title`**: the heading. Default: from the name (`seoAndSharing` becomes "Seo and sharing").
- **`position`**: `"sidebar"` (the default) or `"below"`: after the article's text, or after the form.
- **`fields`**: top-level field names, in order. At least one.
- **`group`**: one tab name or a list. The panel shows on those tabs only.
- **`collapsed`**: `true` starts the panel folded. Each person's own choice is kept in their browser.
- **`description`**: a line under the heading.

Where a field shows:

- A field is in one place: the canvas, one panel, or the form of its tab. The title, the lead, the body and the image cannot also be in a panel.
- The canvas is on the type's default tab: the group with `default: true`, else the first. A type without groups gets a **Write** tab.
- Without `group`, a sidebar panel shows on every tab, and a panel below shows on the tabs of its fields (every tab when they have none).
- On a tab where its panel does not show, a field is in that tab's form.
- Fields of the canvas tab that are in no panel are listed under **More fields**, below the article.
- **All fields** is the plain form with every field.

Meta-validation (`invalid_schema`, paths under `types[i].editor`, each with a `hint`):

- `lead` and `image` need article mode. `panels` is refused in document mode.
- `title`, `body`, `lead` and `image` must name visible top-level fields of the right type.
- At most 20 panels. Panel names follow the rule above and are unique. `position`, `collapsed`, `title` and `description` have their types. Unknown panel keys are refused.
- `group` names tabs of the type.
- Each field of a panel is a visible top-level field (an [inverse field](field-types.md#inverse) counts), listed in one panel only and not in the canvas. Example path: `types[0].editor.panels[1].fields[0]`.

In the [resolved schema](#the-resolved-schema), article mode has every key with its default:

```json
{ "mode": "article", "title": "title", "body": "body", "lead": "excerpt", "image": "mainImage",
  "mentions": false, "people": false,
  "panels": [{ "name": "post", "title": "Post", "position": "sidebar", "fields": ["slug", "plannedFor", "updatedAt"], "collapsed": false }] }
```

The resolved option also carries the document mode's keys (`properties`, `icon`, `cover`, `noteProperties`), which do nothing in article mode. A form with panels resolves with `"mode": "form"` and its `panels`. The layout changes the Studio only: the content, the API, typegen and the website stay the same. Schema changes show `editor_enabled`, `editor_changed` and `editor_disabled`, never breaking. The schema digest of `get_schema` lists the layout of each type that has one.

## Editor layout: width, fieldsets, tabs

```json
{
  "name": "landing", "type": "document",
  "groups": [
    { "name": "content", "title": "Content", "default": true },
    { "name": "seo", "title": "SEO" }
  ],
  "fieldsets": [
    { "name": "cta", "title": "Call to action",
      "collapsible": true, "collapsed": true, "columns": 2 }
  ],
  "fields": [
    { "name": "title", "type": "string", "group": "content", "width": "2/3" },
    { "name": "summary", "type": "text", "group": ["content", "seo"] },
    { "name": "ctaLabel", "type": "string", "group": "content", "fieldset": "cta", "width": "1/2" },
    { "name": "ctaLink", "type": "link", "group": "content", "fieldset": "cta", "width": "1/2" }
  ]
}
```

- `groups` are tabs, `fieldsets` are collapsible sections inside a tab, and `width` places fields on a grid row.
- **A field on several tabs:** `group` takes a list, as in Sanity. The field shows on each of those tabs and on **All fields**, with one value. Its validation markers count on every tab it shows on. Every name must be a declared group, listed once (`422 invalid_schema`).
- A field without `group` shows only on **All fields**, as in Sanity.
- A group or fieldset with `visibility: "private"` makes its fields [private](fields.md#private-fields). The editor marks the tab, the fieldset and each field with a crossed-out eye and **Private**.
- `object` fields and inline object members declare their own `fieldsets` for their sub-fields.
- None of these keys change stored data.

## The resolved schema

`GET /v1/projects/:projectId/schema` returns:

- `schema`: as written;
- `resolved`: what validation, queries and the Studio use;
- `owner`: `code` or `live`. See [Content modeling](../../guides/content-modeling/deploying.md#deploying-the-schema).

`schema` and `resolved` differ only where Separe adds something:

- a document type with `taxonomy` gets its built-in term fields (`title`, `slug`, `code`, `description`, `parent`, `order`), on its default group when it has `groups`. References to it carry `"taxonomy": true`, plus `leafOnly` / `allowCreate` from their options;
- a document type with `tree` gets its built-in `parent` (a reference to the same type). When orderable, it also gets a hidden `order` field after its own fields, and a `Manual order` ordering when it declares none;
- a document type with `featuredImage: true` gets the built-in `featuredImage` image field after its own fields. In `resolved`, `featuredImage` is always `{ "field": "<name>" }`, and `required` and `title` sit on the field itself;
- a document type with `editor` gets the built-in `icon` and `cover` fields it asks for, after its own fields. In `resolved`, `editor` has every key with its default resolved ([Document mode](#document-mode));
- a document type with `options.corrections` gets the built-in corrections log field after its own fields. In `resolved`, `options.corrections` is always `{ "field": "<name>" }` ([Corrections](#corrections));
- the target types of a reference field with `inverse` get the computed [inverse](field-types.md#inverse) field;
- [rollups](field-types.md#rollup) and [formulas](field-types.md#formula) get `readOnly: true`, `returns` and their compiled `groq` (compiled once per schema version);
- form types carry their per-form settings in `form` (notifications, origins, retention …), merged from the project's form settings;
- types from plugins are added with `"plugin": "<name>"`.
