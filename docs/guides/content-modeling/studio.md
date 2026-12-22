---
updated: 2026-12-22
---

# Build types in the Studio

Create a document type with the Studio's wizard and edit the fields of any type in the type builder, without writing code.

The schema in code, every field type and deploying the schema are on [Content modeling](../content-modeling.md).

**On this page**

- [Create a type in the Studio](#create-a-type-in-the-studio)
- [The type builder](#the-type-builder)

## Create a type in the Studio

The Studio's wizard builds a type without code.

1. Open **Schema** and click **Add document type**.
2. Give it a title. The name follows it (`Meeting notes` → `meetingNotes`). Enter goes to the next step.
3. Pick the kind:
   - **Collection**: many documents edited with a form (blog posts, products, events).
   - **Notion-style page**: pages with an icon, a cover, properties and a full-width body. Pages nest.
   - **Page tree**: pages that nest, edited with a form (docs, a knowledge base).
   - **One per site**: exactly one document, or one per website (site settings, a footer).
   - **Website form**: private submissions from a form on your website, read in Submissions.
4. Pick the options: private, translations, featured image, publishing dates, one per website, nesting depth. Only the options that fit the kind are shown.
5. Arrange the starter fields. Each kind starts with its usual fields. A Notion-style page gets title, status, owner, tags and body. A collection gets title, slug, excerpt, body, main image and the publishing dates. The step is the builder's field list: add from the palette, drag to reorder or nest, open a field for its settings.
6. Review the generated `defineType` and the server's check.

What happens next depends on who owns the schema:

- **Managed in code** (a website that deploys its schema): the wizard writes nothing. Copy the code into your site, add the type to `schema` in `separe.config.ts` and deploy:

  ```bash
  npx separe schema diff
  npx separe schema deploy
  ```

- **Edited live** (new projects, and projects without a repository): **Create type** saves it after a dry run.

On a schema managed in code, the first step says so:

- Everyone gets the code to add to the site.
- Admins also get **Edit in the Studio**, for a project without a repository. It switches the schema to live editing after a confirmation. What you entered stays, and the last step then creates the type.

### What each kind writes

Each kind is a few keys of the type definition. The options combine with any kind except a website form.

- **Collection**: none of `singleton`, `tree`, `editor.mode: "document"` or `form`.
- **Notion-style page**: `editor: { mode: "document", icon: true, cover: true }` with `tree: {}`. See [Notion-style pages](../notion-style-pages.md).
- **Page tree**: `tree: {}`, optionally with `maxDepth` (1 to 20) and `orderable`. Documents get built-in `parent` and `order` fields.
- **One per site**: `singleton: true`. The document id is the type name. With `singleton: "perSite"` there is one per website, with the id `<type>--<site id>`.
- **Website form**: `form: { enabled: true, … }`, written with `defineForm` in code. Agents use `create_form` and `update_form` ([Forms](../forms.md)).

The options:

- **Private**: `visibility: "private"`. Add `perDocumentVisibility: true` to make single documents public or private.
- **Translation in the fields**: `localized: true` on text fields. One document holds a value per language.
- **A document per language**: `i18n: "document"`. Not for one per site.
- **Publishing dates**: `options: { dates: { published: "publishedAt", updated: "updatedAt" } }` on two datetime fields.
- **Featured image**: `featuredImage: true` ([Featured image](fields.md#featured-image)).

A one per site type, as the wizard writes it:

```json
{
  "name": "siteSettings",
  "type": "document",
  "title": "Site settings",
  "singleton": true,
  "fields": [{ "name": "title", "type": "string", "title": "Title" }]
}
```

Agents:

- `get_schema { format: "guide" }` returns the same list of kinds, with an example of each. It is generated from the wizard's code, so the two agree.
- `upsert_type` saves a type: send the JSON with `dryRun: true`, then without. The wizard sends the same JSON.

To change a type's fields afterwards, use the builder below.

## The type builder

The type builder edits the fields of any type: add, reorder, nest, set rules and preview the form. It needs a schema that is **edited live** and the `schema:write` permission.

![The type builder: the fields of Blog post grouped by tab, and the settings of one field](../../images/studio-type-builder.png)

**Open it**

1. Open **Schema** and pick a type.
2. Click **Edit fields**.

The builder takes the whole screen. Its header has four tabs:

- **Fields**: the list of fields.
- **Settings**: the type itself: title, icon, tabs, fieldsets and its options.
- **Preview**: the form editors get.
- **Code**: the type as `defineType` code, with your unsaved changes.

**Read the list**

- Each field is one row: the title, with the API name under it, then the kind (an icon and a short word) and what is set (**Required**, **Per language**, **Hidden**, **Read-only**, **Conditional**).
- Long titles and names wrap; nothing is cut off. On a narrow screen the kind and the settings move under the name.
- A type with tabs shows a header per tab, with the fields of that tab under it. Fields without a tab come last, under **No tab**.
- A fieldset is a titled part inside its tab.
- A group of fields or a list of items is one row. Click its arrow to see what is inside. A list with several kinds of item shows each kind by its name ("Inline image").
- **Expand all** and **Collapse all** unfold and fold everything.
- **Filter fields** (on a long list) finds fields by title, name or kind. Clear the filter to reorder again.

**Add a field**

1. Click **Add field** below the list. To add a field to a tab, click the plus in the tab's header.
2. Search the palette ("dropdown", "repeater", "photo") or scroll it. Each kind shows a sketch of its input.
3. Pick a kind. Press Enter to take the first match. Each opening of the palette adds one field, so a double click adds one.

![The field palette with a sketch of each kind](../../images/studio-type-builder-palette.png)

The palette has text and numbers, choices, dates, media, relations, structure and advanced kinds. Every taxonomy and every reusable group of the schema is a kind of its own.

**Change a field**

Click a field. Its settings open in a panel on the right, or in a sheet over the screen on phones. Close it with the cross or Escape.

- **Basics**: title, name, help text, placeholder. The name of a new field follows its title until you type one. It is never the name of another field in the same list: a second `Tags` field becomes `tags2`.
- **What the kind needs**: a select's options, the types a reference points at, a slug's source, the focal point of an image or of a gallery's images (on for a new image or gallery).
- **Rules**: required, shortest and longest, smallest and largest, whole numbers, a pattern, unique.
- **Default value**: what new documents start with.
- **Visibility**: always hidden, read-only, and **Hide when** another field has a value.
- **Translation**: a value per language, in projects with several languages.
- **Layout**: width, tab and fieldset.
- **Advanced**: the field as JSON, for options the panel has no control for.

**Reorder and nest**

- Drag a field by its handle: to another place in its list, into a group or a list of items, or out of one.
- Drag a field under another tab or into a fieldset and it joins that tab or fieldset. It stays the same field: its values do not move.
- **Group of fields** and **List of items** hold their own fields. Unfold one, then add to it with its own **Add field**, or drag a field in.
- A field moved into or out of a group is a new field where it lands: values stored under the old place stay there. Moved back, it is the saved field again.
- Tabs and fieldsets are made on the **Settings** tab. A field also joins one under **Layout** in its settings.

From the keyboard, focus a field and press:

```text
↑ / ↓           go to the field above or below (Home and End: the first and the last)
Enter           open the field's settings; Escape closes them
Alt+↑ / Alt+↓   move up or down among the fields of its tab, fieldset or group
Alt+→           move into the nearest group or list of items
Alt+←           move out of its group, to right after it
```

The handle works from the keyboard too: Space, the arrow keys, Space. The field's menu has the same moves, and **Move to** lists every group.

**Preview, undo, save**

- **Preview** shows the form editors get, with the real inputs. Type in it to try a condition. Nothing is saved.
- Undo and redo are in the header (Ctrl+Z and Ctrl+Shift+Z, ⌘ on a Mac).
- Nothing is saved while you work. A bar at the bottom counts your unsaved changes the way the review lists them: a field with a new title and a new rule is two changes.
- **Review and save** (in that bar) asks the server first. You see each change marked safe or breaking, and how many documents it affects. Then you save.
- **Discard** goes back to the saved type. Undo brings your changes back.

**Rename a saved field**

1. Select the field and click **Rename** next to its name.
2. Type the new name. The dialog counts the documents that will be updated.
3. Click **Rename field**.

The rename happens at once, apart from your other changes. The server takes a snapshot, changes the schema and moves the values in every dataset. It needs a project admin.

- A field inside a group or a list item renames the same way. The dialog shows where it is (`hero.kicker`, `steps[step].heading`).
- A field of a reusable group renames in every type that uses or includes the group. The dialog lists those places.
- What points at the field by name follows it: the list preview, sort options, a slug's source, conditions, the featured image and the publishing dates.

**Remove a field**

Choose **Remove** in the field's menu. For a saved field the dialog says how many documents hold a value. The values stay in the documents, but they leave the form and the schema. Undo brings the field back until you save.

**Type options**

Open the **Settings** tab. It is one page: **Kind**, **About** (title, name, description, icon), **Tabs**, **Fieldsets**, then the options.

- **Kind**: the kinds of **Add document type**: Collection, Notion-style page, Page tree, One per site, Website form. Changing it is described under **Change a type's kind** below.
- **In lists**: the title, second line and image a document shows in lists and references.
- **Sorting**: the sort options editors can pick in a list.
- **Publishing**: the field that holds the authors ([Authors and bylines](fields.md#authors-and-bylines)), the field that keeps the publish date, the one that keeps the last update, whether editors can schedule, the embargo and the corrections log.
- **Who can read it**: private, or each document public or private.
- **Featured image**: none, a built-in image field or an image field of the type; required or not.
- **Page layout**: the icon, the cover and what the page body takes, for a Notion-style page.
- **Nesting**: how many levels documents nest, and whether editors order them by hand.
- **Translation**: a value per language in the fields, or one document per language.
- **Shared fields**: reusable groups whose fields this type includes.

An option that does not fit the kind of type is not offered. A taxonomy has only **Who can read it**. A problem, such as a sort option on a removed field, is shown before you save.

**Change a type's kind**

1. Open the **Settings** tab. **Kind** is the first section.
2. Pick another kind. **One per site** also has **One per website**.
3. Click **Review and save**. The review shows the server's dry run: the change, whether it is breaking, and the documents of the type. Saving needs the same confirmation as any breaking change.

What changes:

- **Collection**, **Page tree**, **Notion-style page** and **One per site** change into each other. Nothing is migrated: the documents stay as they are.
- **One per site** keeps one document, with the type's name as its id. Documents with other ids stay stored. Translations move into the fields, because a singleton has no document per language.
- A **Website form** and a content type do not change into each other. A taxonomy keeps its kind. These kinds are shown as not available, with the reason.

On a schema managed in code, **Kind** is read-only and names the key to set in the definition, such as `singleton: true`.

**Options of a field type**

Each field type declares its options. The builder draws a form from them under **More options**. Field types that a plugin adds get the same form, with the plugin's name above it. Options without a simple control stay under **Advanced**, as JSON.

**Taxonomies**

1. In **Schema**, open the arrow next to **Add document type** and choose **Taxonomy**.
2. Give it a title. Turn on **Terms nest under each other** for a hierarchy.
3. Tick the types that use it. Each gets a field where editors pick terms.
4. Click **Create taxonomy**.

Add the terms in **Content**, where taxonomies are managed ([Taxonomies](../taxonomies.md)). In the builder a taxonomy field has its own settings: one term or several, whether editors may add terms, and only the last level of a hierarchy.

**Reusable field groups**

A reusable group is an [object type](fields.md#reusing-fields): a named list of fields that several types share.

1. Open the arrow next to **Add document type** and choose **Reusable field group**.
2. Give it a title, add its fields and save.
3. In any type, add a field and pick the group under **Reusable groups**.

The list also has the groups that plugins add, such as **SEO**, which brings its own tab ([Add SEO to a type](../seo.md#add-seo-to-a-taxonomy-or-any-other-type)). A group that is only a part of another one can be left out of the list in code ([`palette`](../../reference/schema/types.md#type-definition)).

The group's values are stored under the field's name (`address.city`). Change the group once and every type that uses it follows.

To put the group's fields **directly on a type** instead (`city`, not `address.city`), include the group:

1. Open the **Settings** tab and go to **Shared fields**.
2. Pick the group and click **Include**. With tabs, choose the tab its fields go to.

The included fields are listed in their tab after the type's own, locked: change them in the group. [Reusing fields](fields.md#reusing-fields) has the schema shape.

**A new type in your own Content structure**

A project with its own [Content structure](../structure.md) does not open a new type or taxonomy until the structure names it. The builder says so above the fields. An admin clicks **Add to Content**; everyone else is pointed to Settings › Structure.

**When someone else changed the type**

The builder notices when another person or an agent saves the type while you edit. Nothing is overwritten. You choose:

- **Merge my changes**: your changes go on top of theirs. Fields and settings that only one side changed are all kept. Where both sides changed the same thing, yours is kept and the place is listed, so you can look before saving.
- **Reload**: drop your changes and show the type as it is saved now.

**With AI**

With the [AI module](../ai-assistant.md) on and AI allowed for your role:

- **Describe a type with AI** (the arrow next to **Add document type**): say what the content is. The proposed type opens in the builder, unsaved.
- **Suggest fields** (in the builder): say what is missing. The suggested fields join the list, marked **Proposed**.

Change or remove any proposed field, then **Accept** or **Discard**. Nothing is saved until you review and save. The call uses the project's AI budget and is in the AI log.

You can also ask the [AI assistant](../ai-assistant.md#schema-changes) for a change, such as "add a Status field with Draft, Review and Done to Projects". It answers with a card: the diff, the documents it affects and the server's check. The card has **Apply** on a schema edited live, or the code to copy on a schema managed in code.

**When the builder is read-only**

The header shows a **Read-only** badge. Click it for the reason and what to do. Fields and settings are shown as text.

- **The schema is managed in code**: change the type in `separe.config.ts` and deploy it. The **Code** tab has the type as code. An admin of a project without a repository can click **Edit in the Studio** under the badge.
- **No `schema:write` permission**, or **a plugin's type**: the same read-only view.

**For agents**

Everything the builder does is an API call an agent can make:

```json
{
  "tool": "upsert_type",
  "arguments": {
    "definition": {
      "name": "event",
      "type": "document",
      "fields": [{ "name": "title", "type": "string" }]
    },
    "dryRun": true
  }
}
```

- Save a type: `upsert_type` (dry run first). Pass `ifVersion`, the schema version you read. When someone changed the type since, the call answers `409 schema_type_changed` and replaces nothing.
- Save several types that point at each other: `upsert_type` with `types` instead of `definition`. They are checked together, so the order does not matter, and they save all or none.
- Rename a field: `rename_field`. `source` is a name or a path (`seo.title`, `steps[].title`); `type` may be a reusable group.
- Include a reusable group: `include` on the type.
- Add a type to a custom Content structure: `update_structure`.
- List the field types: `get_schema` with `format: "field-types"`.
- Ask the project's model for a definition: `call_api` with `POST /v1/projects/<project>/schema/propose`. It writes nothing.
