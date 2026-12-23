---
updated: 2026-12-19
---

# Notion-style pages

Make a document type work like Notion. Its documents become **pages**: a cover, an emoji icon, a large title, **properties** at the top and the body full width. Pages nest in a page tree, and the type opens as a **database** with table, board, list, gallery, calendar, timeline, map, chart and record views.

It is one type option, `editor`. Pages stay ordinary documents and properties stay ordinary schema fields, so drafts, publishing, history, references, validation, webhooks, exports and GROQ work unchanged.

Some parts of this page work for every document type, not only Notion-style ones: [database views](notion-style-pages/database-views.md#database-views), [mentions and links](notion-style-pages/connected-pages.md#mentions-and-links), [two-way relations](notion-style-pages/connected-pages.md#two-way-relations), [rollups and formulas](notion-style-pages/connected-pages.md#rollups-and-formulas), [synced blocks](notion-style-pages/connected-pages.md#synced-blocks) and [templates](notion-style-pages/templates.md#templates).

Project [notes](notes.md#icon-cover-and-properties) look the same, with properties of each note's own ([Note or page](workspace.md#note-or-page)). For a documentation tree, read [Knowledge base](knowledge-base.md).

**On this page**

- [Pages](#pages)
- [Try it in the demo](#try-it-in-the-demo)
- [Make a type Notion-style](#make-a-type-notion-style)
- [The editor option](#the-editor-option)
- [Built-in fields](#built-in-fields)
- [Properties](#properties)
- [Permissions](#permissions)
- [Errors and validation codes](#errors-and-validation-codes)

## Pages

- [Notion-style pages: links, mentions, rollups and synced blocks](notion-style-pages/connected-pages.md): mentions and links between pages, links to one block, backlinks, two-way relations, mentions of people, rollups and formulas, and synced blocks.
- [Notion-style pages: templates](notion-style-pages/templates.md): new pages from a template, saving a page as one, placeholders, default and repeating templates, templates over HTTP and for agents.
- [Notion-style pages: database views](notion-style-pages/database-views.md): table, board, list, gallery, calendar, timeline, map, chart and record views, the database header, linked views, filters with me and today, views over HTTP and for agents.
- [Notion-style pages: the Studio tour](notion-style-pages/studio.md): the page editor (icon, cover, title, properties, the text, mentions, blocks, keyboard, phones) and the type's database screen with the page sidebar, views, the editable table and boards.

## Try it in the demo

The demo's **Editorial handbook** is a Notion-style type with everything this page describes:

- **32 pages in four levels**: seven sections, their topics and sub-topics, down to *Start here › Onboarding › Your first week › Accounts and access*. Every page has an emoji icon. The sections and two more pages have a cover.
- **Properties** of many kinds: selects (**State**, **Team**, **Priority**), people (**Owner**, **Facilitator**), a multi-select (**Audience**), tags, dates, numbers, checkboxes, references (**Related pages**), a URL and a text. Pages leave the ones that do not apply empty: only the meeting notes have a **Meeting date**.
- **Eight saved views**: **All pages**, **By state**, **Needs review**, **By team**, **Priorities**, **Meeting notes**, **Review timeline** and **Open work**.
- **Five templates** ([Templates](notion-style-pages/templates.md#templates)): *Handbook page* (the type's default), *Meeting notes*, *Project brief* (with the child pages *Scope*, *Risks* and *Plan*), *Weekly report* and *Post brief*. The automation *Weekly editorial notes* (off) makes meeting notes every Monday.
- **A backlog with rollups and a formula** ([Rollups and formulas](notion-style-pages/connected-pages.md#rollups-and-formulas)): the private type **Backlog item** points at handbook pages. A page shows its **Backlog**, **Open items**, **Next item due** and **Overdue**. *Technical SEO checks* is overdue.
- **Connected pages**: links between pages, mentions of a page and of an author in *Onboarding*, and **Related pages**, which shows on the other page as **Related from**. Open *Alt text* and look at **Backlinks**.
- **Mentions of people**: the draft *Buddy system* mentions the editor and a developer ([Mentions of people](notion-style-pages/connected-pages.md#mentions-of-people)).
- **Linked views**: *Review and approval* shows the blog's **Calendar** view in its text. *Meeting notes* lists the meetings under it with the block's own filter, **Parent page is This page** ([Linked views](notion-style-pages/database-views.md#linked-views)).
- **A synced block**: *Support contacts* shows at the end of two pages ([Synced blocks](notion-style-pages/connected-pages.md#synced-blocks)).
- **Drafts**: two pages that are not published yet, and two published pages with newer drafts.

The handbook is a [private type](access-control/private-content.md#private-types) in the public `production` dataset: the team reads it, the websites and their read tokens never do. Its covers and images are [private files](images-and-media/other-files-and-privacy.md#private-files).

To see it in the Studio, sign in as `demo@example.com` and open **Content › Editorial handbook** in `production`. What to click: [Pages and database views](notion-style-pages/studio.md#pages-and-database-views) and [The page editor](notion-style-pages/studio.md#the-page-editor).

To try it over HTTP:

1. Create the demo project and start the server:

   ```bash
   npm run demo
   npm run dev
   ```

2. Set the address, the project id and the **Agent token** from the output of `separe demo`. The Demo agent may read the private handbook; the Next.js read token may not:

   ```bash
   export SEPARE=http://localhost:4400
   export PROJECT=<project id>
   export TOKEN=<agent token>
   ```

3. Read the type. The answer is the resolved type: the option with its defaults filled in, and the built-in fields:

   ```bash
   curl -s "$SEPARE/v1/projects/$PROJECT/schema/types/handbook" \
     -H "Authorization: Bearer $TOKEN"
   ```

The demo type, shortened (the whole type is in `examples/next-site/separe.schema.ts`):

```ts
export const handbook = defineType({
  name: 'handbook',
  type: 'document',
  title: 'Handbook page',
  visibility: 'private', // the team reads it; the websites never do
  tree: { maxDepth: 4 },
  editor: {
    mode: 'document',
    // Which fields show as properties, in this order.
    properties: [
      'state', 'owner', 'team', 'audience', 'tags', 'reviewedAt', 'reviewDue',
      'related', 'relatedFrom', 'backlog', 'openItems', 'nextItemDue', 'overdue',
      /* … */
    ],
    icon: true,
    cover: true,
    mentions: true, // the body mentions and links any document
  },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({
      name: 'state',
      type: 'string',
      options: {
        list: [
          { value: 'current', title: 'Current' },
          { value: 'review', title: 'Needs review' },
          { value: 'outdated', title: 'Outdated' },
        ],
      },
    }),
    defineField({ name: 'owner', type: 'user', title: 'Owner' }),
    defineField({ name: 'reviewedAt', type: 'date', title: 'Last reviewed' }),
    defineField({ name: 'reviewDue', type: 'date', title: 'Review due' }),
    // `inverse` shows the relation on the other page too, as "Related from".
    defineField({
      name: 'related',
      type: 'array',
      title: 'Related pages',
      of: [{ type: 'reference', to: [{ type: 'handbook' }] }],
      inverse: { name: 'relatedFrom', title: 'Related from' },
    }),
    // Computed from the page's backlog items. An item's `page` field has
    // inverse: { name: 'backlog' }. Nothing is stored.
    defineField({
      name: 'openItems',
      type: 'rollup',
      title: 'Open items',
      options: { relation: 'backlog', calc: 'count', where: 'status != "done"' },
    }),
    // … more properties and two more computed fields
    defineField({ name: 'body', type: 'array', of: handbookBlocks }),
  ],
})
```

The pages, their properties and the views are in `src/cli/seed/handbook-pages.ts`.

## Make a type Notion-style

Add `editor` to a document type. Add `tree` too when pages should nest.

```ts
// separe.config.ts
import { defineConfig, defineField, defineType } from 'separe/schema'

const note = defineType({
  name: 'note',
  type: 'document',
  title: 'Note',
  tree: { maxDepth: 6 },
  editor: {
    mode: 'document',
    title: 'title',
    body: 'body',
    properties: ['status', 'owner', 'tags'],
    icon: true,
    cover: true,
  },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'status', type: 'string', options: { list: ['todo', 'doing', 'done'] } }),
    defineField({ name: 'owner', type: 'user' }),
    defineField({ name: 'tags', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }),
  ],
})

export default defineConfig({ projectId: 'a1b2c3d4', schema: [note] })
```

Deploy it:

```bash
npx separe schema deploy
```

On a live schema, send the same type as JSON. Use `upsert_type` over MCP, or:

```bash
curl -X PUT "$SEPARE/v1/projects/$PROJECT/schema/types/note" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "definition": {
        "name": "note", "type": "document", "tree": { "maxDepth": 6 },
        "editor": { "mode": "document", "icon": true, "cover": true },
        "fields": [
          { "name": "title", "type": "string" },
          { "name": "status", "type": "string",
            "options": { "list": ["todo", "doing", "done"] } },
          { "name": "body", "type": "array", "of": [{ "type": "block" }] }
        ] } }'
```

Tips:

- A `string` with `options.list` or a `boolean` property gives the type a board view.
- Field `description`s show as property hints in the Studio and in what agents read.

### With the Studio's wizard

You can also create a Notion-style type without writing code:

1. Open **Schema** and click **Add document type**.
2. Type the title, for example `Meeting notes`.
3. Pick **Notion-style page** as the kind.
4. Choose the options. **Private** keeps the pages from the website, like the demo's handbook.
5. Keep or change the starter fields: title, status (a select), owner (a person), tags and body.
6. Review the code. It has `editor: { mode: 'document', icon: true, cover: true }` and `tree: { maxDepth: 6 }`.

On a schema edited live, **Create type** saves it and the pages open in Content. On a schema managed in code, copy the code into `separe.config.ts` and deploy it. See [Studio: Add a document type](studio.md#add-a-document-type).

## The editor option

`editor` takes these keys. All are optional.

- **`mode`**: `"document"` shows the page editor. `"form"`, the default, keeps the normal form. The built-in fields work in both modes. `"article"` is a writing canvas with a sidebar, for long articles: [Article layout and panels](../reference/schema/types.md#article-layout-and-panels).
- **`title`**: a top-level `string` field, shown as the large heading. Default: the field named `title`. Document mode needs one.
- **`body`**: a top-level Portable Text field (an `array` with a `block` member), shown full width. Default: the first one. A type without one is a database of properties only.
- **`properties`**: field names shown as properties, in this order. Default: every other visible top-level field. The title, the body, hidden fields and the built-in fields are never properties. Fields inside fieldsets and groups can be listed: properties are ordinary fields.
- **`icon`**: `true` adds the built-in `icon` field.
- **`cover`**: `true` adds the built-in `cover` field.
- **`mentions`**: `true` lets the body [mention and link documents](notion-style-pages/connected-pages.md#mentions-and-links). Every document type can be mentioned, except form submission types and singletons. `{ to: [{ type: "post" }] }` names the types instead. Document mode only, and the type needs a body. [People](notion-style-pages/connected-pages.md#mentions-of-people) can be mentioned by default; `{ people: false }` or `false` turns that off.

Rules, checked when the schema is saved (`422 invalid_schema`, with `details[].path` such as `types[0].editor.body`):

- Document types only. Not singletons, taxonomies or form submission types.
- Unknown keys are refused. The message lists the allowed ones.
- Own fields may not be named `icon` or `cover` while that flag is on.

The [resolved schema](../reference/schema/types.md#the-resolved-schema) (`resolved` in `GET …/schema`, `GET …/schema/types/:name`, `get_schema { type, format: "full" }`) carries the option with every default filled in:

```json
{
  "mode": "document",
  "title": "title",
  "body": "body",
  "properties": ["status", "owner", "tags"],
  "icon": true,
  "cover": true,
  "noteProperties": false,
  "mentions": false,
  "people": true
}
```

- With `mentions`, the resolved body shows what the shortcut added: the `mention` member and `options.links.internal` on its `block` member. With `people`, the `mention` member has `people: true`.
- `noteProperties` is the built-in note type's own properties ([Notes](notes.md#icon-cover-and-properties)). A project's schema cannot set it.
- `get_schema` marks document-mode types `[document-mode]` and lists their title, body and properties for agents.
- In TypeScript, `separe/schema` exports the option as `EditorOption`.

## Built-in fields

The flags add ordinary schema fields, after the type's own fields:

- **`icon`**: a `string` (`options.emoji: true`), at most 32 characters. Store one emoji, such as `"🗺️"`.
- **`cover`**: an `image` with a focal point (`options.hotspot`).

Localization:

- With `i18n: "document"`, every translation has its own icon and cover. They are copied into a new translation (`translate: "copy"`).
- With field-level localization they are shared by every language and never sent to translation (`translate: "ignore"`).

Query them like any field:

```groq
*[_type == "handbook"]{ title, icon, "cover": cover.asset->url }
```

Turning a flag off keeps the stored values. They become `unknown_field` data, as when you remove any field.

## Properties

A page's properties are the fields of its type. Every page of the type has the same ones, so views, filters, the API, agents and generated types all see them.

- A value only some pages need is a field too. The page hides a property while it is empty, and **+ Add property** offers it.
- To add a property to every page, add a field to the type: **+ New property** on a page ([Add a property to every page](notion-style-pages/studio.md#add-a-property-to-every-page)), the type builder, `upsert_type` or your `separe.config.ts`.
- A value a document holds for a field its type does not have is an `unknown_field` warning. [Data integrity](data-integrity.md) lists such values, and its clean-up removes them.

## Permissions

- Reading views and rows needs `content:read` on the dataset.
- Saving and deleting a shared view needs `content:write` on the dataset and on the view's type. A role limited to some types (`types`) saves views of those types only.
- A personal view needs only `content:read`. Nobody else lists, reads, changes or deletes it: it answers `404` for them.
- A role with a read list (`types.read`) does not see the views of other types. They answer `404`, as if they did not exist.
- Views of a [private type](access-control/private-content.md#private-types) need the private-type grant, like its documents.
- Anonymous callers and write-only tokens (`content:create`) never read views.
- Rows show only the documents you may read. Drafts need `content:read`, as for any query.
- [Templates](notion-style-pages/templates.md#templates) need `content:write` on the type: to list them, read them and use them. Rows, trees and queries never show them.
- [Rollups](notion-style-pages/connected-pages.md#who-sees-what) count only the related documents you may read. Templates never count.

See [Permissions](../reference/permissions.md).

## Errors and validation codes

HTTP errors:

- **`invalid_schema`** (`422`): the `editor` option is wrong. `details[].path` names the key.
- **`view_invalid`** (`422`): a view does not fit the schema. `details.path` names the part, such as `groupBy`, and the hint says what fits.
- **`view_not_found`** (`404`): no such view, or a view of a type you cannot read. List the views with `GET /v1/views/documents?scope=project:<id>&type=<type>` or `list_views`.
- **`not_found`** (`404`): the type does not exist or you cannot read it. The hint lists the types you can read.
- **`view_needs_page`** (`400`): a view with `"@page"` was read without `page`.
- **`bad_request`** (`400`): a bad cursor, limit, perspective or body.

Template errors ([Templates](notion-style-pages/templates.md#templates)):

- **`templates_not_supported`** (`422`): the type cannot have templates (a singleton or per-site singleton, a form submission type, a taxonomy, a built-in type).
- **`template_not_found`** (`404`): no such template, or one you may not read.
- **`not_a_template`** (`422`): the id names a page, not a template, or a page inside a template.
- **`already_a_template`** (`422`): **Save as template** of a template. Duplicate it instead.
- **`template_type_mismatch`** (`422`): the template is of another type than the one asked for.
- **`template_parent`** (`422`): a page under a template, or a template's page under a page.
- **`tree_parent_type`** (`422`): the parent of a new page from a tree type's template is of another type.
- **`invalid_template`** (`400`): `_template` is not `true`, or a description is not text of at most 280 characters.
- **`template_unchanged`** (a write warning): a write tried to change `_template`. A document never becomes a template or stops being one.

Schema check codes of rollups and formulas, in `details[].code` of `invalid_schema`: [Checks when the schema is saved](notion-style-pages/connected-pages.md#checks-when-the-schema-is-saved).

Validation codes, by feature:

- **Mentions and links to documents** ([Mentions and links](notion-style-pages/connected-pages.md#mentions-and-links)): `reference_type`, `reference_missing`, `unknown_member_type`, `link_kind_not_allowed` and `block_missing`.
- **Mentions of people** ([Mentions of people](notion-style-pages/connected-pages.md#mentions-of-people)): `unknown_member_type` (an error: the field takes no people), and the warnings `user_missing` and `mention_no_access` (nobody is notified). Listing who may be mentioned answers `403 forbidden` without `content:write`.
- **Synced blocks** ([Synced blocks](notion-style-pages/connected-pages.md#synced-blocks)): the errors `synced_block_cycle` and `synced_block_limit`, and the warning `reference_missing` (the original is gone).
- **Linked views** ([Linked views](notion-style-pages/database-views.md#linked-views)): the error `view_unavailable` and the warning `view_missing`.
- **A note's own properties** ([Notes](notes.md#icon-cover-and-properties)): `property_value`, `reference_type`, `reference_missing`, `duplicate_property` and `max` (more than 50).

See [Validation codes](../reference/validation-codes.md) and the [HTTP API errors](../reference/http-api.md#errors).
