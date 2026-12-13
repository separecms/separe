# From Notion

A Notion workspace is nested pages and databases. Both map onto Separe's [Notion-style pages](../../../docs/guides/notion-style-pages.md): a wiki becomes a page tree, a database becomes a document type with properties, and links between pages become links to documents. For an export, use the importer (below). For the Notion API, or full control of the model, write a script as for any other source ([general](general.md), [import-scripts](import-scripts.md)).

Guides: [Migrating from Notion](../../../docs/guides/migrating/notion.md), [Notion-style pages](../../../docs/guides/notion-style-pages.md), [Knowledge base](../../../docs/guides/knowledge-base.md).

## The importer (an export)

The server imports a Notion export (**Markdown & CSV**, with subpages, the `.zip` as it is) in one step. Always a dry run first; show the report to the user.

- CLI: `separe-server dataset import Export.zip --dataset migration --dry-run`, then without `--dry-run` (`--url --project --token` for a running server). Options: `--page-type` (an existing tree type), `--as published`, `--columns '{"<database>": {"<column>": "person"}}'` (kinds: person, relation, formula, skip, …).
- HTTP: `POST /p/<project>/v1/import/<dataset>/notion?dryRun=1` with the `.zip` as the body (`Content-Type: application/zip`); the answer is the same report.
- It creates `notionPage` (a page tree) and one `notion<Title>` type per database (needs `schema:write` and a live schema; on a schema in code, add the report's `definition`s first), guesses column kinds (select, multi-select, date, checkbox, number, URL, email, person to a member else text, relation to references), rewrites links to mentions and `doc:` links, uploads files, and maps callouts, code, tables, equations, to-dos, dividers and toggles; what the target body does not hold falls back (counted in `unsupported`).
- Ids are `notion-<32 hex>`: importing again leaves pages unchanged in Notion alone (edits made in Separe stay, `documents.keptEdits`); a page changed on both sides is a conflict (`documents.conflicts`), skipped unless `--conflict overwrite`. Rollups and formulas come as values (`computed_as_value`): recreate them as `rollup` / `formula` fields.
- Check the report's `warnings` (`person_as_text`, `relation_as_text`) and `invalid`, then verify as below.

## Get the content out

Two sources work. Pick one and snapshot it to disk before you transform anything.

| Source | What you get | Use it when |
|---|---|---|
| **Export › Markdown & CSV** (with *Include subpages* and *Create folders for subpages*) | one `.md` per page, sub-pages in a folder named after the page, each database as a `.csv` plus a folder of row pages, files next to the pages | a one-time move of a wiki; no API setup |
| **The Notion API** (an internal integration shared with the pages) | pages, blocks, databases with typed properties, relations by page id, people by user id | databases with relations, rollups or people; repeatable delta runs |

In an export, file and folder names end with the page's 32-character hex id (`Style rules 1a2b3c….md`). Keep that id: it is the stable key for ids and for rewriting links. The API gives the same id with dashes.

## Map the model

Design the Separe schema first (the client skill `separe-content-modeling`), then map:

| Notion | Separe |
|---|---|
| A wiki: pages under pages | one document type with `tree: { maxDepth }` and `editor: { mode: 'document', icon: true, cover: true, mentions: true }` |
| A database | a document type with `editor: { mode: 'document', properties: [...] }`; its saved views are recreated after the import ([Views and linked views](#views-and-linked-views)) |
| A linked database inside a page | a linked view block in the body, `{ _type: 'databaseView', view: '<view id>' }` |
| Title property | the `title` string field |
| Text, Number, Checkbox, Date, URL, Email, Phone | `string` or `text`, `number`, `boolean`, `date` or `datetime`, `url`, `email`, `string` |
| Select, Status | `string` with `options.list` (copy the options; a board view groups by it) |
| Multi-select | `array` of `string` with `options.list`, or `options.layout: 'tags'` for free tags |
| Person | a `user` field (`multiple: true` for several) when the people are project members; otherwise a reference to an `author` or `person` type |
| Files & media | `image` or `file` fields, or an `array` of them; upload the files |
| Relation | a `reference` (limit 1) or an `array` of `reference` to the other type |
| Relation shown on both databases | the same, with `inverse: { name, title }` on the reference field. Import only one side: the other is computed |
| Rollup, Formula | a `rollup` or `formula` field ([rollups and formulas](../../../docs/guides/notion-style-pages/connected-pages.md#rollups-and-formulas)); nothing is stored, so do not import the values |
| Created time, Last edited time, Created by | the system fields `_createdAt` and `_updatedAt` (set by the import; an admin token may keep `_createdAt` with `keepCreatedAt`) |
| A property only a few pages have | a schema field the other pages leave empty |
| Page icon (emoji), cover | the built-in `icon` and `cover` fields |
| Sub-page | a child page: `parent: '<id of the parent page>'` |
| Sub-items (a self-relation) | the page tree (`parent`), not a second relation |
| Comments, page history, permissions | not migrated. Private workspaces map to a private type or [private documents](../../../docs/guides/access-control/private-content.md#private-documents) |

A relation with `inverse`:

```ts
defineField({ name: 'project', type: 'reference', to: [{ type: 'project' }], inverse: { name: 'tasks', title: 'Tasks' } })
```

## Ids and order

- **Ids:** `notion-<32 hex id>`, or a readable id you derive once and store in a map file (`handbook-style-rules`). Ids are letters, digits, `_` and `-`. Reruns with `createOrReplace` then converge.
- **Order:** types without relations first, then the pages top-down (a parent before its children), or the whole batch in one transaction. A published page needs a published parent.
- **Sibling order:** set `order` from the position in the export or the API (10, 20, 30 …).
- **Two passes for links:** import every page first, then the bodies, so every link target exists. Links are weak references, so a missing target is a warning, not an error.

## Convert the content

Send the text as Markdown and everything else as explicit blocks, mixed in one array ([markdown](markdown.md#images-and-other-non-text-parts) has the pattern).

| In the export | Write |
|---|---|
| Headings, lists, quotes, bold, italic, inline code, strike-through, links | Markdown; the server converts it |
| To-do items (`- [ ]`, `- [x]`) | Markdown; the server makes to-do items (`listItem: 'todo'`, `checked`) |
| Callouts (`<aside>` with an emoji) | the built-in `callout` block (`{ _type: 'callout', tone, text }`), or `> [!NOTE]` in Markdown |
| Toggles (`<details>`) | the built-in `toggle` block (`{ _type: 'toggle', title, body }`), or the `<details>` Markdown as it is |
| Dividers (`---`) | Markdown; a `divider` block where the field holds one |
| Code blocks | the built-in `code` block (`{ _type: 'code', language, code }`) |
| Tables | the built-in `table` block |
| Images | upload with `client.assets.upload('image', bytes, { filename, altText })`, then an image member with `asset: '<asset id>'` |
| Embeds, bookmarks, videos | the built-in `embed` or `video` blocks, or a link |
| Equations | an `equation` block (`{ latex }`); a `code` block with `language: 'latex'` where the body has no `equation` member |
| Toggle headings | a heading with `toggle: true`, its content after it |
| Synced blocks | one original document, then a `syncedBlock` member in each page that shows it ([synced blocks](../../../docs/guides/notion-style-pages/connected-pages.md#synced-blocks)) |
| Buttons | no equivalent: keep the text, or leave a note for an editor |

Strip the hex id from titles (`Style rules 1a2b3c…` → `Style rules`), and drop the repeated title heading at the top of each exported file.

### Links between pages

This is the part that makes the import feel like Notion. Never keep `notion.so` URLs or relative file paths.

In an export, a link to another page is a relative link to its file, URL-encoded. A mention of a page looks the same:

```text
See [Style rules](Writing%201a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d/Style%20rules%203c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f.md) first.
```

Rewrite both with the map from Notion id to Separe id:

```ts
const NOTION_ID = /([0-9a-f]{32})(?:\.md)?(?:#[^)]*)?$/

/** `[text](…<32 hex>.md)` becomes a link to the document; a link whose text is the page's own title becomes a mention. */
function rewriteLinks(md: string, ids: Map<string, { id: string; title: string }>): string {
  return md.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text: string, href: string) => {
    const hit = NOTION_ID.exec(decodeURIComponent(href))
    const target = hit && ids.get(hit[1])
    if (!target) return all // an external URL, or a page outside the import
    return text.trim() === target.title ? `@[${target.title}](doc:${target.id})` : `[${text}](doc:${target.id})`
  })
}
```

- `@[Title](doc:<id>)` is a mention: it shows the page's current title. The title in brackets is not stored.
- `[text](doc:<id>)` is a link to the document. `doc:<id>#<block key>` points at one block, when you gave that block a `_key` yourself.
- The body field must allow them: `editor: { mentions: true }` on the type, or a `mention` member and `options.links.internal` on its `block` member. Without it the write reports `unknown_member_type` for a mention and warns `link_kind_not_allowed` for a link.
- Through the API, a mention is a rich text item of type `mention` with a `page` id, and a link has `href` set to a page URL ending in the id. Map both the same way.
- People mentions (`@Ana`) map to `@[Ana](user:<user id>)` when Ana is a project member who may read the page (`GET /p/<project>/v1/mentions/<dataset>/people?documentId=<id>` lists them); otherwise write the name as text. Pages written one by one, or in writes of up to 10 documents, notify the people they mention; dataset imports and writes of more than 10 documents with mentions notify nobody, so load a migration that way ([Mentions of people](../../../docs/guides/notion-style-pages/connected-pages.md#mentions-of-people)).

### Relations

A database's CSV has one column per relation, holding the titles of the related pages (with their URLs in newer exports). Titles are not unique, so prefer the API, which gives page ids. Either way, write plain ids; the server wraps them:

```ts
tx.createOrReplace({ _id: 'notion-…', _type: 'task', title: row.Name, project: ids.get(projectNotionId)?.id })
```

Import the side that holds the reference. With `inverse` on that field, the other database shows the relation without any data.

## Views and linked views

Notion's saved views are not in the export, nor in the API's page data. Recreate the ones people use once the pages are imported:

- Over HTTP (`content:write` on the type), dry run first. The body is the view: `type`, `name`, `kind` (`table`, `board`, `list`, `gallery`, `calendar`, `timeline`, `map`, `chart` or `record`), and `columns`, `sort`, `filter` and `groupBy` as needed:

  ```bash
  npx separe api PUT '/v1/views/documents/tasks-by-state?scope=project:{project}&dataset=migration&dryRun=true' \
    --data '{ "type": "task", "name": "By state", "kind": "board", "groupBy": "state" }'
  ```

- In the Studio: open the type, **Add view**, then change its filters, columns and layout.
- Over MCP, the server skill `separe-content-ops` creates them with its view tool.

A linked database inside a Notion page becomes a linked view block. Allow it in the body field, next to the `block` member:

```ts
defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'databaseView' }] })
```

- Write it after the view exists: `{ _type: 'databaseView', view: 'tasks-by-state' }`. In a Markdown body it is a line of its own: `[databaseView: query_view { "id": "tasks-by-state" }]`.
- A linked database with its own filters keeps them on the block: `filter` (added to the view's), `sort` (replaces the view's), `filterMode: 'replace'` (only the block's filters). Notion's **This page** filter is the value `"@page"`: `{ _type: 'databaseView', view: 'all-tasks', filter: [{ field: 'project', op: '==', value: '@page' }] }` shows the tasks of whichever project page holds the block.
- Validation refuses personal views and default views of private types (`view_unavailable`); a view that does not exist is a warning (`view_missing`).
- Websites never receive these blocks: anonymous and public reads drop them. The site queries the view's list itself.

Guide: [Linked views](../../../docs/guides/notion-style-pages/database-views.md#linked-views).

## Check the result

Run against a scratch dataset with `dryRun` first ([verification-and-cutover](verification-and-cutover.md)). Then:

- **Counts:** pages per type against the export.
- **Dead links:** validation warnings with the code `reference_missing` name mentions and links whose target was not imported.
- **Leftover URLs:** search the bodies for `notion.so` and `.md)`:

  ```bash
  npx separe documents query '*[_type == "handbook" && (pt::text(body) match "notion.so*")]{ _id, title }'
  ```

- **Backlinks:** a page that many pages linked in Notion lists them. Each answer says how they link (a field, a mention, a link):

  ```bash
  curl "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/data/backlinks/production/<page id>" -H "Authorization: Bearer $SEPARE_MIGRATION_TOKEN"
  ```

- **The tree:** open the type in the Studio and compare the sidebar with Notion's.
