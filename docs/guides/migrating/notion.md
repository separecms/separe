---
updated: 2026-12-08
---

# Migrating from Notion

Move a Notion workspace to Separe. A wiki of nested pages becomes a page tree. A database becomes a document type with properties and saved views. Links and mentions between pages become links and mentions of documents.

Both map onto [Notion-style pages](../notion-style-pages.md). The importer does it in one command from a Notion export ([Import an export](#import-an-export)). For full control, write your own script instead: start at [Get the content out](#get-the-content-out).

Read [Migrating to Separe](README.md) first: it has the plan, the staging dataset, verification and cutover.

**On this page**

- [Import an export](#import-an-export)
  - [What the importer maps](#what-the-importer-maps)
  - [The mapping report](#the-mapping-report)
  - [Import again](#import-again)
  - [Safety and limits](#safety-and-limits)
  - [With an agent (MCP)](#with-an-agent-mcp)
  - [Over HTTP](#over-http)
- [Get the content out](#get-the-content-out)
- [What maps to what](#what-maps-to-what)
- [Ids and order](#ids-and-order)
- [Convert the content](#convert-the-content)
- [Links between pages](#links-between-pages)
- [Relations](#relations)
- [Views and linked views](#views-and-linked-views)
- [With an agent](#with-an-agent)
- [Check the result](#check-the-result)
- [Limits](#limits)

## Import an export

1. In Notion, open **Settings › Export all workspace content** (or **••• › Export** on one page).
2. Choose **Markdown & CSV**, turn on **Include subpages** and **Create folders for subpages**, and download the `.zip`.
3. Run a dry run. `dataset import` sees that the file is a Notion export. It writes nothing and prints the mapping report:

   ```bash
   npx -p @separecms/server separe-server dataset import Export-7f3a.zip --dataset migration --dry-run
   ```

4. Read the report: the types it creates, the documents, the files, and what falls back.
5. Import. The documents are written as drafts:

   ```bash
   npx -p @separecms/server separe-server dataset import Export-7f3a.zip --dataset migration
   ```

6. Check the pages in the Studio, then publish them, or import again with `--as published`.

On a running server, add `--url`, `--project` and `--token` (a token with `content:write`):

```bash
npx -p @separecms/server separe-server dataset import Export-7f3a.zip \
  --url https://cms.example.com --project a1b2c3d4 --token "$TOKEN" \
  --dataset migration --dry-run
```

Flags:

- `--dataset`: the dataset to import into. Default: the project's default dataset, locally and with `--url`.
- `--project <id>`: the project, on this server's database. Required with `--url`.
- `--page-type <type>`: an existing tree type with a rich-text body for the pages, instead of `notionPage`.
- `--as published`: publish what is imported. It needs `content:publish`.
- `--conflict overwrite`: replace pages that changed in Notion and were edited in Separe since the last import. See [Import again](#import-again).
- `--columns <JSON | @file.json>`: the kind of a database column, instead of the guessed one. See [Columns](#columns).
- `--json`: the report as JSON.

### What the importer maps

**Pages** become documents of a Notion-style page type:

- The type is `notionPage`, with a page tree, an icon and mentions. The importer creates it when it is missing.
- The hierarchy of the export is the page tree (`parent`), and the order of the export is the order of the pages.
- An emoji at the start of a title becomes the page's icon.

**Databases** become one Notion-style type each, named `notion<Title>`, such as `notionTasks`:

- The title column is `title`. Each other column is a property field.
- The rows come from the CSV. A row's page (the `.md` next to the CSV) gives the row its text.
- The type's description holds the Notion id, `(notion:<id>)`, so a second import finds it again.

Column kinds are guessed from the values:

- **Select**: few distinct values, repeated → `string` with `options.list`.
- **Multi-select**: comma-separated values → an `array` of `string` with `options.list`.
- **Date**: `November 17, 2026` → `date`; with a time → `datetime`. A range keeps its start.
- **Checkbox**: `Yes` / `No` → `boolean`.
- **Number**: `3`, `1,200`, `$5`, `40%` → `number`.
- **URL**, **Email** → `url`, `email`.
- **Person**: names or emails of project members → a `user` field (an array of them for several people). Anyone who is no member keeps the column as text, with the warning `person_as_text`.
- **Relation**: links to other pages of the export → an array of references to their type. Pages outside the export keep the titles as text (`relation_as_text`).
- **Rollup, Formula**: the export has only their values. Pass `formula` or `rollup` in `--columns` to import the values, then recreate the field as a [rollup or formula](../notion-style-pages/connected-pages.md#rollups-and-formulas) (`computed_as_value`).
- Anything else → `string`, or `text` for long values.

**The text** of each page is converted to Portable Text:

- Headings, paragraphs, lists, quotes, bold, italic, code and links: as they are.
- A link to another page of the export: a mention when its text is the page's title, else a link to the document.
- A link to a database on a line of its own: a [linked view](../notion-style-pages/database-views.md#linked-views) of the imported type.
- Images and files next to the page: uploaded to the media library, as `image` and `file` blocks.
- Code blocks: the `code` block, with the language.
- Tables: the `table` block.
- Callouts (`<aside>`): a `callout` block with the icon, a tone and the text.
- Equations (`$$`): an `equation` block. A body without an `equation` member gets a `code` block with the language `latex`.
- Toggle headings (`<details>` with a heading as the summary): a heading with `toggle: true`, its content after it.
- Toggles (`<details>`): a `toggle` block with the summary as its title and the content as its body.
- To-dos: to-do items, ticked or not.
- Dividers: a `divider` block.

With `--page-type`, an existing type may not take every block. Each block then falls back to text, and the report counts it (`table_as_text`, `callout_as_quote`, `code_as_text`, `image_as_text`). A toggle falls back to its summary in bold and then its content (`toggle_flattened`), a to-do to a bullet item that starts with ☐ or ☑ (`todo_as_bullet`), and a divider is left out.

### Columns

`--columns` sets the kind of a column by database title (or Notion id) and column name:

```json
{ "Tasks": { "Owner": "person", "Score": "formula", "Internal notes": "skip" } }
```

Kinds: `string`, `text`, `number`, `boolean`, `date`, `datetime`, `url`, `email`, `select`, `multiSelect`, `person`, `relation`, `skip`, `formula`, `rollup`.

### The mapping report

Every run prints the report. The JSON form (`--json`, the HTTP answer, MCP) has these parts:

- `source`: pages, databases, rows and files in the export, and the files that were skipped (`page_too_large`, `database_too_large`).
- `types`: each type with `action` (`create` or `reuse`), its fields and the column each comes from (`column`, `kind`), and `definition`, the type as it is created.
- `documents`: `total`, `create`, `update`, `unchanged`, `conflict`, `keptEdits`, `byType`, the first 50 ids that change in `changed`, and the first 50 conflicts in `conflicts`.
- `assets`: the files and images to upload, and their size.
- `links`: links rewritten to imported pages, and links that point nowhere.
- `unsupported`: what fell back or was left out, by kind, with a count and an example.
- `warnings`: `person_as_text`, `relation_as_text`, `computed_as_value`, `field_missing`, `row_without_csv`, `no_tree`, `too_many_columns`, `import_conflict`.
- `invalid`: documents with validation errors after the import. They are kept as drafts.
- `validated`: `false` for a dry run that creates types, because the documents can only be validated once the types exist.

Creating types needs `schema:write` and a schema edited live. On a schema in code, add the `definition`s from the dry run to `separe.config.ts`, deploy, then import.

### Import again

Each document's id comes from Notion: `notion-<32 hex id>`. A row without its own page gets an id from its database and its title (the second row with the same title gets its own), so adding a row above it does not change it.

Every import writes revisions of the kind `import`. The next import compares each page with its last imported revision:

- **Unchanged in Notion**: left as it is. Edits you made in Separe since stay. The report counts them in `documents.keptEdits`.
- **Changed in Notion, not edited in Separe**: updated in its draft.
- **Changed in Notion and edited in Separe**: a conflict. The page is skipped, and the dry run lists it in `documents.conflicts`. Import with `--conflict overwrite` (MCP `overwrite: true`, HTTP `overwrite=1`) to replace your edits with Notion's version.
- A page that exists but was never imported counts as edited in Separe.
- Files are deduplicated by content, so they are not uploaded twice.

So a second import of the same export changes nothing.

### Safety and limits

The importer treats the export as untrusted:

- The `.zip` is read in memory, never unpacked to disk.
- Paths that leave the archive (`..`, absolute paths, drive letters), symbolic links, encrypted entries and ZIP64 archives are refused (`422 invalid_archive`).
- Zip bombs are refused (`413 too_large`): at most 20,000 files, 100 MB per file, 256 MB unpacked in all, and a compression ratio of 200:1. The sizes in the archive's headers are not trusted: each file's real size, checksum and ratio are checked as it is unpacked, and unpacking stops at the 256 MB total. Entries that share their data are refused (`422 invalid_archive`).
- The text is read with the same Markdown reader as every other write, and the links are filtered after it:
  - links to pages of the export become mentions and links to documents;
  - `http`, `https`, `mailto` and `tel` links stay;
  - any other link keeps only its text;
  - mentions and links to documents written in the text itself are dropped (`mention_dropped`, `link_dropped`).
- HTML in the Markdown is removed, its text kept.
- The import notifies nobody: its revisions have the kind `import`.
- One import takes at most 2,000 pages and rows and 1,000 files. A page over 2 MB or a CSV over 20 MB is skipped (`page_too_large`, `database_too_large`). A CSV has at most 10,000 rows (`413 too_large`) and 500 columns (`too_many_columns`: the rest are left out). The upload is limited to 512 MB.
- One import may run for 5 minutes. It pauses between pages, so the server keeps answering other requests.
- Every check (permissions, limits, conflicts, pages of another type) runs before anything is saved. When one fails, no type is created and no file uploaded. A failure after that names what was already done in `details.partial`. Importing again continues from there.
- Notion's large exports come as `Part-N.zip` files inside one `.zip`. The importer reads them.

Permissions:

- `content:write` on the dataset.
- `assets:write` when the export has images or files.
- `schema:write` when types are created.
- `content:publish` with `--as published`.

### With an agent (MCP)

`import_notion` takes the `.zip` as `base64` or a public `url`, up to 20 MB either way. Use the CLI or HTTP for larger exports. Call it with `dryRun: true` for the report, then with `confirm: true` for the import:

```text
import_notion { "base64": "<the .zip>", "dataset": "migration", "dryRun": true }
import_notion { "base64": "<the .zip>", "dataset": "migration", "confirm": true }
```

It also takes `pageType`, `publish`, `overwrite` and `columns`. It is annotated destructive, because an import replaces drafts. Show the report to the user before the real import.

### Over HTTP

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/import/migration/notion?dryRun=1" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/zip' --data-binary @Export-7f3a.zip
```

Query parameters: `dryRun=1`, `pageType`, `publish=1`, `overwrite=1`, `columns` (JSON). The answer is the mapping report, with `201` when written. See the [HTTP API](../../reference/http-api/datasets.md#notion-import).

The importer reads the export only. The Notion API, with an integration token, is not supported yet: use the export, or a script ([Get the content out](#get-the-content-out)).

## Get the content out

The rest of this page is for an import with your own script.

Two sources work. Pick one, and save it to disk before you transform anything.

- **Export › Markdown & CSV**, with **Include subpages** and **Create folders for subpages**.
  - You get one `.md` file per page, sub-pages in a folder named after their page, and each database as a `.csv` plus a folder of row pages. Files sit next to their pages.
  - Use it for a one-time move of a wiki. No API setup.
- **The Notion API**, with an internal integration shared with the pages.
  - You get pages, blocks, databases with typed properties, relations by page id and people by user id.
  - Use it for databases with relations, rollups or people, and for repeatable delta runs.

In an export, file and folder names end with the page's 32-character hex id (`Style rules 1a2b3c….md`). Keep that id: it is the stable key for document ids and for rewriting links. The API gives the same id with dashes.

## What maps to what

Design the schema first ([Content modeling](../content-modeling.md)). Then map, Notion first:

- **A wiki (pages under pages)** → one document type with a page tree and the page editor:

  ```ts
  defineType({
    name: 'handbook', type: 'document',
    tree: { maxDepth: 6 },
    editor: { mode: 'document', icon: true, cover: true, mentions: true },
    fields: [
      defineField({ name: 'title', type: 'string' }),
      defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
    ],
  })
  ```

- **A database** → a document type with `editor: { mode: 'document', properties: [...] }`.
- **Title property** → the `title` string field.
- **Text, Number, Checkbox** → `string` or `text`, `number`, `boolean`.
- **Date** → `date` or `datetime`.
- **URL, Email, Phone** → `url`, `email`, `string`.
- **Select, Status** → `string` with `options.list`. Copy the options. A board view groups by it.
- **Multi-select** → an `array` of `string` with `options.list`, or `options.layout: 'tags'` for free tags.
- **Person** → a `user` field (`multiple: true` for several) when the people are project members. Otherwise a reference to a `person` type.
- **Files & media** → `image` or `file` fields, or an `array` of them. Upload the files.
- **Relation** → a `reference`, or an `array` of references to the other type.
- **A relation shown on both databases** → the same, with `inverse` on the reference field ([Two-way relations](../notion-style-pages/connected-pages.md#two-way-relations)). Import only one side: the other is computed.

  ```ts
  defineField({
    name: 'project', type: 'reference', to: [{ type: 'project' }],
    inverse: { name: 'tasks', title: 'Tasks' },
  })
  ```

- **Rollup, Formula** → a [`rollup` or `formula` field](../notion-style-pages/connected-pages.md#rollups-and-formulas). Nothing is stored: define the field and the value is computed when read. Do not import the values.
- **Created time, Last edited time** → the system fields `_createdAt` and `_updatedAt`. An admin token keeps `_createdAt` with `keepCreatedAt`.
- **A property only a few pages have** → a schema field too; the other pages leave it empty ([Properties](../notion-style-pages.md#properties)).
- **Page icon (emoji), cover** → the built-in `icon` and `cover` fields.
- **Sub-page** → a child page: `parent` set to the parent page's id.
- **Sub-items (a self-relation)** → the page tree (`parent`), not a second relation.
- **Saved views of a database** → [database views](../notion-style-pages/database-views.md#database-views) of the type, created after the import.
- **A linked database inside a page** → a [linked view](../notion-style-pages/database-views.md#linked-views) block in the body.
- **Private pages** → a private type, or [private documents](../access-control/private-content.md#private-documents).

## Ids and order

- **Ids:** `notion-<32 hex id>`, or a readable id you derive once and keep in a map file (`handbook-style-rules`). Ids are letters, digits, `_` and `-`. Reruns with `createOrReplace` then update the same documents.
- **Order:** types without relations first. Then the pages top-down, a parent before its children, or the whole batch in one transaction. A published page needs a published parent.
- **Sibling order:** set `order` from the position in the export or the API: 10, 20, 30 …
- **Two passes for links:** write every page first, then the bodies, so every link target exists. Links are weak references, so a missing target is a warning, not an error.

## Convert the content

Send the text as Markdown, and everything else as explicit blocks, in one array ([Markdown: images and other parts](markdown.md#images-code-and-other-parts)):

- **Headings, lists, quotes, bold, italic, inline code, strike-through, links:** Markdown. The server converts it.
- **To-do items** (`- [ ]`, `- [x]`): Markdown. The server makes to-do items (`listItem: "todo"`, `checked`).
- **Callouts** (`<aside>` with an emoji): the built-in `callout` block, `{ _type: 'callout', tone, text }`, or a GitHub alert (`> [!NOTE]`) in Markdown.
- **Toggles** (`<details>`): the built-in `toggle` block, `{ _type: 'toggle', title, body }`, or the `<details>` Markdown as it is.
- **Dividers** (`---`): Markdown. It becomes a `divider` block where the field holds one.
- **Code blocks:** the built-in `code` block, `{ _type: 'code', language, code }`.
- **Tables:** the built-in `table` block.
- **Images:** upload the file, then an image member with `asset` set to the asset id.
- **Embeds, bookmarks, videos:** the built-in `embed` or `video` members, or a link.
- **Equations:** an `equation` block, or a `code` block with the language `latex` where the body has no `equation` member.
- **Synced blocks:** make the content an original once, then a `syncedBlock` member in each page that shows it ([Synced blocks](../notion-style-pages/connected-pages.md#synced-blocks)).
- **Buttons:** no equivalent. Keep the text, or leave a note for an editor.

Strip the hex id from titles (`Style rules 1a2b3c…` → `Style rules`). Drop the repeated title heading at the top of each exported file.

## Links between pages

Never keep `notion.so` URLs or relative file paths. Rewrite them to documents.

In an export, a link to another page is a relative, URL-encoded link to its file. A mention of a page looks the same:

```text
See [Style rules](Writing%201a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d/Style%20rules%203c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f.md) first.
```

Markdown written to a Portable Text field understands two forms:

- **`@[Title](doc:<id>)`** is a mention. It shows the page's current title. The title in brackets is not stored.
- **`[text](doc:<id>)`** is a link to the document. `doc:<id>#<block key>` points at one block, when you gave that block a `_key` yourself.

Rewrite both with a map from Notion id to Separe id:

```ts
const NOTION_ID = /([0-9a-f]{32})(?:\.md)?(?:#[^)]*)?$/

// `[text](…<32 hex>.md)` becomes a link to the document.
// A link whose text is the page's own title becomes a mention.
function rewriteLinks(md: string, ids: Map<string, { id: string; title: string }>): string {
  return md.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text: string, href: string) => {
    const hit = NOTION_ID.exec(decodeURIComponent(href))
    const target = hit && ids.get(hit[1])
    if (!target) return all // an external URL, or a page outside the import
    return text.trim() === target.title
      ? `@[${target.title}](doc:${target.id})`
      : `[${text}](doc:${target.id})`
  })
}
```

- The body must allow them: `editor: { mentions: true }` on the type ([Mentions and links](../notion-style-pages/connected-pages.md#mentions-and-links)). Without it, a write reports `unknown_member_type` for a mention and warns `link_kind_not_allowed` for a link.
- Through the API, a mention is a rich text item of type `mention` with a `page` id, and a link has an `href` ending in the page id. Map both the same way.
- People mentions (`@Ana`): for a project member, write `@[Ana Novak](user:<user id>)` ([Mentions of people](../notion-style-pages/connected-pages.md#mentions-of-people)). Saving it notifies the person once. A write that touches more than 10 documents notifies nobody, so a batched import stays quiet. For anyone else, write the name as text.

## Relations

A database's CSV has one column per relation, holding the titles of the related pages. Titles are not unique, so prefer the API, which gives page ids. Either way, write plain ids: the server turns them into references.

```ts
tx.createOrReplace({
  _id: `notion-${row.id}`,
  _type: 'task',
  title: row.Name,
  project: ids.get(row.projectNotionId)?.id,
})
```

Import the side that holds the reference. With `inverse` on that field, the other database shows the relation without any data.

Flat databases without rich text can go in as CSV instead of a script ([CSV import and export](../csv.md)). Relation columns name the other document by id, or by a unique field with `references`.

## Views and linked views

Notion's saved views are not in the export. Recreate the ones people use after the import:

- **In the Studio:** open the type, choose **Add view**, then change its filters, columns and layout ([Pages and database views](../notion-style-pages/studio.md#pages-and-database-views)). Layouts are table, board, list, gallery, calendar, timeline, map, chart and record.
- **Agents:**

  ```text
  upsert_view { "id": "tasks-by-state", "type": "task", "name": "By state",
                "layout": "board", "groupBy": "state", "dryRun": true }
  ```

A linked database inside a page becomes a linked view block. Turn linked views on for the body, then write the block once the view exists:

```ts
defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'databaseView' }] })
```

In Markdown, a linked view is a line of its own:

```text
[databaseView: query_view { "id": "tasks-by-state" }]
```

As a block, it stores the view's id:

```json
{ "_type": "databaseView", "view": "tasks-by-state" }
```

Personal views and default views of private types are refused (`view_unavailable`).

A Notion linked database with its own filters keeps them on the block. Notion's **This page** filter (in database templates) is `"@page"`, the page the block sits in:

```json
{ "_type": "databaseView", "view": "all-tasks",
  "filter": [{ "field": "project", "op": "==", "value": "@page" }] }
```

The block's filters are added to the view's; its `sort` replaces the view's ([This page and the block's own filters](../notion-style-pages/database-views.md#this-page-and-the-blocks-own-filters)).

## With an agent

Connect the agent and install the skills as in [With an agent](README.md#with-an-agent). Then ask, for example:

```text
Move our Notion handbook into Separe. The export (Markdown & CSV, with subpages) is unzipped
in migration/raw/notion.

1. List the pages, databases and properties, and propose Notion-style types for them.
2. Write a script that imports the pages as a page tree, keeps the Notion ids in the document ids,
   rewrites links between pages to mentions and doc: links, and uploads images and files.
3. Import into the migration dataset with a dry run, then for real, as drafts.
4. Recreate the Tasks database's board and table views, and the linked views on the project pages.
5. Report pages per type, dead links, and anything left as a notion.so URL.
```

The agent reads the tree with `get_page_tree` and a page with `get_document { format: "text" }`, moves pages with `move_page`, and lists what links to a page with `get_backlinks` ([Knowledge base: agents](../knowledge-base.md#agents-mcp)).

## Check the result

Run against the staging dataset with dry runs first ([Verify](README.md#verify)). Then:

- **Counts:** pages per type, against the export.
- **Dead links:** validation warnings with the code `reference_missing` name mentions and links whose target was not imported.
- **Leftover URLs:** search the bodies for `notion`:

  ```bash
  npx separe documents query \
    '*[_type == "handbook" && pt::text(body) match "notion"]{ _id, title }' \
    --dataset migration
  ```

- **Backlinks:** a page that many pages link to should list them:

  ```bash
  npx separe api GET '/p/{project}/v1/data/backlinks/migration/handbook-style-rules'
  ```

- **The tree:** open the type in the Studio and compare the page sidebar with Notion's.

## Limits

- **The importer reads the export.** The Notion API needs a script.
- **Rollups and formulas** come as their values. Recreate them as [rollups and formulas](../notion-style-pages/connected-pages.md#rollups-and-formulas).
- **Saved views** are not in the export. Recreate them.
- **Synced blocks** come as their text in each page. Make an original and use [synced blocks](../notion-style-pages/connected-pages.md#synced-blocks) again where you need them.
- **Buttons** have no equivalent block.
- **Not migrated by the importer:** comments, page history, page permissions and people mentions (they stay text).
- **Websites do not get linked views.** Anonymous and public reads receive a page without its `databaseView` blocks. Query the view's list on the website instead.
