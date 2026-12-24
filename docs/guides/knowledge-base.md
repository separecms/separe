---
updated: 2026-12-23
---

# Knowledge base

Keep a **knowledge base** in a project: a handbook, internal docs, support answers or policies, written as nested pages like in Notion. For the chat panel that answers from it, read [AI assistant](ai-assistant.md).

- Editors browse it as a tree in the Studio.
- The [AI assistant](ai-assistant.md) answers questions from it, with citations.
- External agents search and read it over MCP.

For when a note is enough and when to write a page, read [Note or page](workspace.md#note-or-page).

To cite the exact paragraph an answer came from, or to search the text of uploaded PDF and Word files, read [Passages and file text](passages.md).

A knowledge base is ordinary content: a document type with the **`tree` option**. Every page is a document with drafts, publishing, history, references, webhooks, exports and the usual permissions. Add the **`editor` option** for Notion-style pages with icons, covers, properties and saved views ([Notion-style pages](notion-style-pages.md)).

**On this page**

- [Try it in the demo](#try-it-in-the-demo)
- [Model a knowledge base](#model-a-knowledge-base)
- [The tree option](#the-tree-option)
- [Translatable page trees](#translatable-page-trees)
- [Private datasets and permissions](#private-datasets-and-permissions)
- [Working with pages in the Studio](#working-with-pages-in-the-studio)
- [Large trees](#large-trees)
- [Linking to pages](#linking-to-pages)
- [Query pages with GROQ](#query-pages-with-groq)
- [The assistant answers from it](#the-assistant-answers-from-it)
- [Agents (MCP)](#agents-mcp)
- [HTTP API](#http-api)
- [Errors and validation codes](#errors-and-validation-codes)

## Try it in the demo

The demo project has a knowledge base: the **Editorial handbook**, 32 pages of the team's onboarding, writing, SEO, image and publishing rules, meeting notes and templates.

1. Create the demo project:

   ```bash
   npx separe-server demo   # npm run demo in a checkout
   ```

2. In the Studio, open **Content › Editorial handbook** in `production`. The pages are a tree four levels deep: **Writing › Style rules › Links and references › Citing sources**, **Images and media › Alt text** and more.
3. Set up a model in **Server admin › AI**, open the assistant and ask "How long may a meta description be?". The answer cites **Titles, excerpts and meta descriptions**.

How the demo is set up:

- The type is `handbook`, with `tree: { maxDepth: 4 }` and `editor: { mode: 'document', … }`. Its pages have emoji icons, covers, properties such as **State**, **Owner** and **Review due**, and saved table and board views ([Notion-style pages](notion-style-pages.md#try-it-in-the-demo)).
- Pages link to each other in their text and through the **Related pages** property, a list of references.
- The type is private (`visibility: 'private'`) in the public `production` dataset. The team reads it; the websites and their read tokens never do ([Private types](access-control/private-content.md#private-types)).
- **Settings › AI** names it as the knowledge source: `{ "dataset": "production", "types": ["handbook"] }`. The assistant reads it as you, so members who may read the type get answers from it.

The demo's website pages are a tree type too (`page`, with `tree: { maxDepth: 4 }`). Their built-in `parent` gives the nested URLs, such as `/about/careers/open-positions` ([URLs and routing](urls-and-routing.md#3-permalinks)).

The demo also has a [translatable page tree](#translatable-page-trees): **Content › User guide** (type `guide`).

- It has seven English pages and their German translations. The **Publishing** branch is not translated, on purpose.
- Pick **DE** in the tree's language switcher to see the German tree.
- The rows of the English tree show which pages lack a German version (`1/2`).
- Open **Scheduled releases** and create its German translation from the language menu. The Studio asks to translate **Publishing** first.
- The Next.js example renders both trees as docs pages: `/guide` in English and `/de/guide` in German.

## Model a knowledge base

One document type with `tree` is enough. Its pages get a built-in `parent` (a reference to another page of the same type) and a hidden `order`. You only define the content fields.

Define the type in `separe.config.ts`:

```ts
// separe.config.ts
import { defineConfig, defineField, defineType } from 'separe/schema'

const kbPage = defineType({
  name: 'kbPage',
  type: 'document',
  title: 'Handbook',
  icon: 'book-open',
  tree: { maxDepth: 4 },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'summary', type: 'text', description: 'One or two sentences. Search shows it as the snippet.' }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
    defineField({ name: 'owner', type: 'user', description: 'Who keeps this page up to date.' }),
    defineField({ name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'kbPage' }] }] }),
  ],
})

export default defineConfig({
  projectId: 'a1b2c3d4',
  api: { url: 'https://cms.example.com', tokenEnv: 'SEPARE_SCHEMA_TOKEN' },
  schema: [kbPage],
})
```

Then deploy it ([Deploying the schema](content-modeling/deploying.md#deploying-the-schema)):

```bash
npx separe schema deploy
```

On a live schema, send the same type as JSON with the MCP tool `upsert_type`, or over HTTP:

```http
PUT /v1/projects/:projectId/schema
```

The type:

```json
{
  "name": "kbPage",
  "type": "document",
  "title": "Handbook",
  "icon": "book-open",
  "tree": { "maxDepth": 4 },
  "fields": [
    { "name": "title", "type": "string", "validation": { "required": true } },
    { "name": "summary", "type": "text" },
    { "name": "body", "type": "array", "of": [{ "type": "block" }] }
  ]
}
```

Tips:

- Write page bodies in **Portable Text** (`array` of `block`).
- Link pages with references (`related`, or [internal links](content-modeling/rich-text.md#rich-text-with-portable-text) in the body). They survive renames and moves.
- A short `summary` (or `description`) helps search. It is the snippet of a hit and counts more than the body text.
- Keep one tree type per knowledge base. Several knowledge bases can share the type in separate datasets, such as a public help center in `production` and an internal handbook in a private `handbook` dataset.
- An internal handbook next to public content can also be its own private type, as in the demo.

## The tree option

Set `tree: { maxDepth?, orderable? }` on a document type:

- **`maxDepth`** (default: none): the deepest level a page may sit at, from 1 to 20. `maxDepth: 1` allows top-level pages only.
- **`orderable`** (default `true`): pages get a hidden `order` number and keep the order you give them. With `false`, siblings sort by title, and the type has no `order` field.

Every page of a tree type has these built-in fields. Your own fields may not use the names.

- **`parent`** (a reference to the same type): the page this one sits under. It is empty for a top-level page.
- **`order`** (a hidden number): the position among its siblings, lower first. The Studio and `move_page` renumber siblings in steps of 10. In a level of more than 200 pages, a move changes only the pages whose order must change.

The write pipeline checks these rules on every save, drafts included:

- **No cycles**: a page cannot be its own parent or sit under one of its own child pages (`tree_cycle`).
- **Depth**: with `maxDepth`, neither the page nor anything below it may end up deeper than allowed. Moving a page with a deep subtree is refused when the subtree would not fit (`tree_max_depth`).
- **Same type**: `parent` must point to a page of the same type (`reference_type`).
- **Moving a page moves its subtree**: child pages point at their parent, so they follow it wherever it goes.
- **Deleting a page with child pages is refused** (`409 page_has_children`), unless the child pages are deleted in the same request. The Studio, and the tree's [delete route](#http-api) with `"children": "reparent"`, move them up one level instead. They take the deleted page's place among its siblings.
- **A published page needs a published parent**, as with every strong reference. Publish parents first, or publish the branch in one [release](releases.md).

A tree type cannot also be:

- a [taxonomy](taxonomies.md), because a hierarchical taxonomy already has a term tree;
- a singleton.

A tree type can be translated in either way: with [localized fields](localization.md#field-level-translation) (one tree, a value per language) or with `i18n: "document"` (one tree per language, see [Translatable page trees](#translatable-page-trees)).

The schema diff reports `tree_enabled` and `tree_disabled` (not breaking), `tree_max_depth_tightened` (breaking: existing pages may be too deep) and `tree_max_depth_relaxed`.

To turn `tree` on for a type that already has a `parent` reference field, remove your own `parent` field from the type. The built-in one has the same stored shape, so existing values keep working.

## Translatable page trees

Add `"i18n": "document"` to a tree type to keep **one document per language** ([Document-level translation](localization.md#document-level-translation)). Each language then has **its own page tree**, as in WordPress with WPML:

```json
{
  "name": "page",
  "type": "document",
  "i18n": "document",
  "tree": {},
  "fields": [
    { "name": "title", "type": "string", "validation": { "required": true } },
    { "name": "slug", "type": "slug", "options": { "source": "title" } }
  ]
}
```

The rules:

- **A parent is a page in the same language.** A German page cannot sit under an English one (`tree_parent_language`).
- **A new translation goes under the translation of its source's parent.** Translating *Team* (under *About*) into German puts it under the German *About*. It also takes the source's order.
- **When that parent has no translation yet**, the translation starts at the top level. The translate action answers with the warning `tree_parent_not_translated` (`details.parent` names the parent). The Studio asks first: translate the parent, or put the page at the top level.
- **Structure is independent per language.** Moving a page in one language does not move its translations, so a language can have its own order or an extra section.
- **The structure fields are never copied field by field.** `parent` and `order` have the translate mode `ignore`, so translation sync and new translations never put a page under a page of another language.

### Sync the structure from a language

To give the translations the structure of one language again, sync it. Each translation moves under the translation of its source's parent, in the source's order. A translation whose source's parent is not translated yet is skipped and listed. Pages without a source are left alone.

- **Studio**: open the tree, then **⋯ › Sync structure…**. Pick the source language and the target languages. The dialog shows the dry run (which pages move, which are skipped) before **Sync**.
- **HTTP** (`content:write`):

  ```http
  POST /p/:projectId/v1/tree/:dataset/:type/sync-structure
  Content-Type: application/json

  { "from": "en", "to": ["de"], "dryRun": true }
  ```

- **MCP**: `sync_page_structure` with `{ type, fromLang?, toLangs?, ids?, dryRun? }`.

### Keep the structure in sync automatically

With `"translationSync": true` on the type, a move in the **default language** moves the translations the same way, in the same transaction. Moves in other languages stay in that language. See [Translation sync](localization.md#translation-sync).

### Per-language permalinks and queries

- A `/{path}` [permalink](urls-and-routing.md) with `"parentField": "parent"` uses each language's own slugs and parents: `/about/team` in English, `/de/ueber-uns/team` in German.
- `separe::ancestors`, `separe::descendants` and `separe::path` follow the parent references, so they stay within the page's language.
- The tree view, the tree picker, `GET …/tree` and `get_page_tree` show one language at a time (`lang`, default: the default language).

## Private datasets and permissions

Keep a team's knowledge base from the public in one of two ways. Neither serves a page to anonymous readers.

- **A private type** in a public dataset: add `visibility: 'private'` to the type. The demo's Editorial handbook works this way, next to the websites' content in `production`. Members read it with their role. Tokens read it only when their type scope names it (`types.read`), so the website's read token never sees it ([Private types](access-control/private-content.md#private-types)).
- **A private dataset**: everything in it needs a session or a token. Use it when the knowledge base has its own content model or its own team.

To share single pages of a private type, add `perDocumentVisibility: true` to it:

- Pages stay private by default. **Make public…** in a page's menu shares one, like **Share to web** in Notion.
- Sharing a page shares the pages below it. A page without its own setting inherits from its parent pages. **Reset to inherited…** takes a page's own setting off again.
- Images uploaded into a page become public with it.
- A shared page gets a URL and is on the website. Share its parent pages too, because a page under a private parent has no URL ([Inheritance in page trees](access-control/private-content.md#inheritance-in-page-trees)).

Make a dataset private:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/datasets" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "name": "handbook", "visibility": "private" }'
```

Who sees what follows the normal [access control](access-control.md):

- Members read the dataset with their role. A [custom role](access-control/members.md#custom-roles) limited to other datasets (`datasets: ["production"]`) or to other document types (`types.read`) never sees the pages: not in the desk, in queries, through the assistant or through MCP.
- Tokens see it only when their dataset scope includes it and they hold `content:read`.
- The MCP knowledge tools and the assistant always read with the caller's own access.
- Writing pages needs `content:write`. Deleting them, like every delete, needs `content:publish`.

## Working with pages in the Studio

Open the type in the desk (**Content › Handbook**). An unfiltered list of a tree type is a **tree view**.

- **Expand and collapse** with the chevrons, the arrow keys, or **⋯ › Expand all / Collapse all**. The open page's ancestors always stay expanded.
- **Add a page**: **New** adds a top-level page. The **+** on a row, or **Add child page** in its menu, adds a page inside it. Type the title and press Enter: the new page opens in the editor.
- **Reorder and nest by dragging** a row. Move it right to nest it.
- **The same from the keyboard**: **Alt+↑ / Alt+↓** move a page among its siblings, **Alt+→** nests it under the page above, and **Alt+←** moves it out one level.
- **Move to…** (in the row menu, or **M** on a focused row) opens a searchable list of every page it can move under, and the top level. Pages where the move would break `maxDepth` are left out.
- Rows show how many **child pages** a page has, and its draft or published status.
- Rows show the page's [featured image](../reference/schema/types.md#featured-image) as a small thumbnail, or its `preview.select.media`, as the other lists do. A page without one shows the type icon. Types without any image show no thumbnail.
- **Delete…** asks first. For a page with child pages, it offers to move them up one level.
- **Site-scoped types** (`siteScoped: true`, such as the demo's pages): with a site picked in the Studio, the tree shows that site's pages, and a new page belongs to that site. A page whose parent is on another site shows at the top level.

A tree type in [document mode](notion-style-pages.md) shows the same tree as the sidebar of its home, next to its database views. There the rows show the page icons instead of thumbnails and child counts, and the row menu adds **Rename** and **Duplicate** ([Pages and database views](notion-style-pages/studio.md#the-page-sidebar)).

The editor of a page shows the **breadcrumb** (its ancestors, each a link) in the header, and a **Child pages** list at the bottom with **Add child page**. Everything works at phone width and from the keyboard.

In a [translatable tree](#translatable-page-trees):

- A **language switcher** next to the title shows one language's tree. The language is in the URL (`?lang=de`), so links keep it.
- Each row shows how many languages the page has (`2/3`). The tooltip names the missing ones.
- New pages start in the language you are looking at.
- The editor's breadcrumb and **Child pages** follow the document's language.

## Large trees

A tree with more than **1,000 pages** loads one level at a time, as [large taxonomies](taxonomies.md) do:

- The tree view shows the top level first. Expanding a page loads its child pages.
- The filter box searches **all pages on the server** and shows each hit with its ancestors.
- **Move to…** searches all pages on the server too.
- Dragging, the keyboard moves, breadcrumbs and **Child pages** work as in a small tree.
- The footer says **Levels load on demand**.
- A level with more than 5,000 pages loads in parts. A row at the end of the loaded part says how many pages are loaded (`5,000 of 12,400`) and has **Load more**. The tree picker has **Show more** in the same place.

Scripts page the same way: see the `parent`, `q` and `offset` parameters of the [HTTP API](#http-api). Agents page the first level of `get_page_tree` with `page` and `pageSize`.

## Linking to pages

Pages link to each other in three ways:

- **In the text:** a mention (`@`) or a link to a page. Both follow renames and never break when a page moves. Turn them on with `editor: { mentions: true }` on a Notion-style type, or on the body's `block` member ([Mentions and links](notion-style-pages/connected-pages.md#mentions-and-links)).
- **As a property:** a reference field, described below. With `inverse`, the other page shows the relation too ([Two-way relations](notion-style-pages/connected-pages.md#two-way-relations)).
- **Backlinks:** every page lists the pages that link to it ([Backlinks](notion-style-pages/connected-pages.md#backlinks)).

Do not paste a Studio URL or a website URL to link a page: it breaks when the page is renamed, and it is not a backlink.

A reference to a tree type opens a **tree picker** in the editor:

```json
{ "name": "related", "type": "array", "of": [{ "type": "reference", "to": [{ "type": "kbPage" }] }] }
```

- It applies when every target of the reference, or of an array of references, is the same tree type. A reference with several target types keeps the flat search picker.
- With an empty search box you browse the tree. **←** and **→** fold and unfold a branch.
- Search results and the selected chips show each page's **path**, so two pages called *Overview* are easy to tell apart.
- Rows and chips show the page's thumbnail (featured image or preview media), like the tree view.
- An array of references picks several pages, shown as chips. **Backspace** removes the last one.
- The field's `options.filter` applies. The server evaluates it with your access, like the flat picker's query. Pages outside the filter stay visible for the structure but cannot be picked.
- A page's own **Parent page** field leaves out the page and everything below it.
- In a [translatable tree](#translatable-page-trees), the picker shows the tree of the document's language.
- In a site-scoped tree (`siteScoped: true`), the picker shows the pages of the site picked in the Studio, like the tree view. A page whose parent is on another site shows at the top level.
- Large trees load level by level and search on the server. Long levels have **Show more**.

### Create a page from the picker

Type a title in the search box. The list ends with **Create a page**:

- **at the top level**;
- **in** the page you last moved to in the tree (with the arrow keys or the pointer), before you typed;
- **in** the parent of the document you are editing, when that document is a page of the same tree (a new page next to it).

The new page:

- is a **draft**, linked right away. Publish it before you publish the document that links to it;
- is placed last among its new siblings;
- is in the document's language in a translatable tree, and belongs to the picked site in a site-scoped tree;
- needs `content:write` for the type. Places where `maxDepth` would be exceeded are not offered.

## Query pages with GROQ

Pages are documents, so [GROQ-lite](../reference/groq-lite.md) reads them as usual. The hierarchy functions that taxonomies use work for page trees too:

```groq
// Top-level pages, in their order
*[_type == "kbPage" && !defined(parent)] | order(order asc) { _id, title }

// The child pages of a page
*[_type == "kbPage" && parent._ref == $id] | order(order asc) { _id, title }

// A page with its breadcrumb and children
*[_type == "kbPage" && _id == $id][0] {
  title, body,
  "breadcrumb": separe::ancestors(_id)[] { _id, title },
  "path": separe::path(_id, $lang, " › "),
  "children": *[_type == "kbPage" && parent._ref == ^._id] | order(order asc) { _id, title }
}

// Everything in a section (the page and all pages below it)
*[_type == "kbPage" && _id in separe::descendants($sectionId)] { _id, title }
```

- `separe::ancestors(id)` returns the ancestor documents, root first.
- `separe::path(id, lang?, separator?)` returns their titles joined, such as `Engineering › On-call › Escalation`.
- `separe::descendants(id)` returns the id and every id below it.

For a whole tree in display order in one request, use [`GET /p/:projectId/v1/tree/:dataset/:type`](#http-api).

## The assistant answers from it

Add the dataset as a **knowledge source** in **Settings › AI** (project admins). Agents use `update_settings` with `section: "ai"` and this `value`:

```json
{ "knowledge": { "sources": [{ "dataset": "handbook", "types": ["kbPage"] }] } }
```

The [assistant](ai-assistant.md#knowledge-base-and-citations) then:

- searches the sources and the open dataset;
- reads pages in full;
- walks the tree (`list_child_pages`);
- **cites** the pages it used. A citation links to the page in the Studio and names where it sits (`Engineering › On-call`).

The assistant always reads with the person's own access. Someone who may not read the private dataset gets no answer from it.

## Agents (MCP)

Agents use six tools, in the policy groups `content.read` and `content.write`. They are plain content tools, so they work whether or not AI is turned on in the project.

- **Two are core tools:** `search_documents` with `knowledge: true` is the search, and `get_document { format: "text" }` returns a page as text.
- **Four are in the toolset `pages`:** `get_page_tree`, `get_backlinks`, `move_page` and `sync_page_structure`.

When the project has a page tree type, a Notion-style type or knowledge sources, the default MCP URL lists `get_page_tree`, `get_backlinks`, `move_page` and `list_mentionable_people` with the [core tools](../reference/mcp-tools/core-tools.md#core-tools). Load `sync_page_structure` with the toolset:

```text
…/mcp?toolsets=core,pages
```

### The tools

- **`search_documents { knowledge: true }`** takes `{ q, dataset?, types?, pageSize?, docs? }`. `pageSize` is 1–25, default 8. Without `dataset`, it searches the project's knowledge sources, or the default dataset when none are set. `docs: true` adds up to 3 sections of the Separe docs (read one with `read_docs`). It returns:

  ```text
  → { sources, found, indexing?, note?, hint?,
      hits: [{ id, dataset, type, typeTitle, title, snippet, score,
               matched, breadcrumb, studioUrl }],
      docs?: [{ path, title, heading, anchor, snippet, uri }] }
  ```

  `found: false` means no source matched. `note` then asks the agent to say so instead of answering from general knowledge.

  - It uses the project's [search](search.md) engine: field weights, stems, the last word as a prefix, typos corrected when nothing matches, then words inside words. `matched` says which: `words`, `typos` or `substring`.
  - `snippet` is plain text around the match, or the page's description.
  - `score` compares hits of one dataset only. With several sources, the ones that matched whole words come first and take turns.
  - `indexing: true` means a search index was being built, so hits may be missing (`GET /v1/projects/:pid/search/status` follows it).

- **`get_page_tree`** takes `{ dataset?, root?, depth?, page?, pageSize?, lang?, types? }`. `depth` is 1–5, default 1. It lists the top-level pages, or the pages under `root` with the root's ancestors:

  ```text
  → { root, tree: [{ id, type, title, hasChildren, studioUrl, children? }],
      page, pageSize, total, pages, truncated }
  ```

  - The first level is paged like every list: `page` (from 1) and `pageSize` (default 100, at most 500). `total` counts the pages of the first level, `pages` the answer pages.
  - One answer holds at most 500 pages in all levels. When `truncated` is true, a deeper level was cut: ask again with that page as `root`, or with a smaller `depth`.
  - `lang` picks the tree of one language in a [translatable tree](#translatable-page-trees). The default is the default language.

- **`get_document { format: "text" }`** (a core tool) takes `{ id, format: "text", dataset?, maxChars? }`. It returns the page as text, with `breadcrumb`, `ancestors`, `children`, `status`, `updatedAt` and `studioUrl`.
  - The text has each field under its label. Portable Text is Markdown, a choice shows its title, a reference the title of the page it points to, and a list its items.
  - A [Notion-style page](notion-style-pages.md) also returns `icon`, `cover` (`{ asset }`) and `properties`: the type's properties in order, with the names saved views use:

    ```text
    properties: [
      { name: "state", title: "State", kind: "string", value: "review", text: "Needs review" },
      { name: "priority", title: "Priority", kind: "string", value: "High", text: "High" }
    ]
    ```

  - A person property holds a user id (`value` keeps it). The `text` and the page text show a label for the person, and `people` (`{ "<user id>": { name, avatar?, former? } }`) lists every person the page names. What the label says depends on who asks ([People in answers](notion-style-pages/database-views.md#people-in-answers)):
    - **A person in the project** (an account connection, a personal agent token) and project admins get the name members see, and `Former member` for someone who left.
    - **A project token** gets `Member` for everyone, unless the person's profile is public: then the public display name and picture.
  - Mentions in the text are written `@[Title](doc:<id>)`, mentions of people `@[Name](user:<id>)` and links to documents `[text](doc:<id>)`. Write them the same way in Markdown.
  - [Rollups and formulas](notion-style-pages/connected-pages.md#rollups-and-formulas) are in `properties` with `kind: "rollup"` or `"formula"`, their `value` and `returns`. [Inverse relations](notion-style-pages/connected-pages.md#two-way-relations) have `kind: "inverse"`.
  - `synced` lists the page's [synced blocks](notion-style-pages/connected-pages.md#synced-blocks), each `{ key, id, title, text }`, with the original's body as Markdown (`text: null` when you may not read it). For an original, `syncedIn` counts the pages that show it.
  - `backlinks: { total, top }` counts the documents that link to the page and lists the first ten.

- **`get_backlinks`** takes `{ id, dataset?, types?, perspective?, limit?, cursor?, includeTree? }`. It lists the documents that point at a page and how: a reference field, a mention or a link in the text (with a snippet), a relation property of a note. Call it before you rename, unpublish or delete a page. It returns:

  ```text
  → { id, total, next,
      backlinks: [{ id, type, title, icon, status, updatedAt, studioUrl,
                    via: [{ kind, field, title?, block?, path?, snippet? }] }] }
  ```

  With `map`, it answers how pages and other documents relate, and with `map: { findings: true }` the pages nothing points at ([Relation map](relation-map.md#agents)).

- **`move_page`** takes `{ id, parent?, before? | after? | index?, dryRun?, dataset? }`. It moves or reorders a page of a tree type, and its child pages move with it. It moves a [taxonomy](taxonomies.md) term the same way. `parent` is a page id or `null` for the top level. It needs `content:write`.
  - A caller that may publish moves the published pages too. For the [agent policy](ai-agents.md#agent-policies) that is publishing, so "Ask before publishing" holds the move for a person.
  - A caller that cannot publish moves the drafts. The siblings it reorders get drafts too.
  - For a caller with a [limit on changes](access-control/members.md#limit-a-role-to-some-documents-fields-or-languages), a move changes only the pages whose order must change. All of them, and every page below the moved one, must be inside the limit.
- **`sync_page_structure`** takes `{ type, fromLang?, toLangs?, ids?, dryRun?, dataset? }`. It copies the structure of one language onto the translations in a [translatable tree](#translatable-page-trees). It returns `changes`, `skips` and the counts. Run it with `dryRun: true` first. It needs `content:write`.

### A typical session

Against the demo, with the demo's agent token, **Demo agent** (it may read the private handbook):

```text
search_documents { "q": "alt text", "knowledge": true }
→ hits[0]: { id: "handbook-alt-text", type: "handbook", title: "Alt text",
             breadcrumb: ["Images and media"], studioUrl: "…" }

get_document { "id": "handbook-alt-text", "format": "text" }
→ { text: "…## The rules…", breadcrumb: ["Images and media"], children: [], … }
```

Agents create and edit pages with the ordinary tools, `create_document` and `edit_document`. `parent` accepts a plain id and becomes a reference. For `create_document`:

```json
{ "attributes": { "title": "…", "parent": "<page id>" } }
```

[Agent policies](ai-agents.md) apply as usual. A policy that requires approval for writes queues `move_page`, and one that asks before publishing queues it for callers that may publish.

### Private knowledge bases and agents

An agent reads a private type only when its credential is granted the type ([Private types](access-control/private-content.md#private-types)). Without the grant the pages do not exist for it, so the agent cannot tell an empty handbook from a hidden one. Separe tells it:

- `get_project_context` lists `privateContent: { readable, notGranted }`.
- An empty knowledge search or `get_page_tree` answer has a `hint` that names the private types the credential was not granted, and where an admin grants them.
- `get_document` (both formats) answers `not_found` with a hint that a private type may be the reason.

Grant the type:

- **Project token:** **Settings › API › Connections › Edit** (tick the type under **Document types**), or `types: { read: ["*", "handbook"] }` on `PATCH …/tokens/:id` in a Studio session.
- **OAuth connection:** the backing token under **Settings › API › Connections**.
- **Personal agent token:** **Account › Connections › Read private data**.

The demo's **Demo agent** token is granted the handbook. The website's read token and new OAuth connections are not.

## HTTP API

The tree routes of a type:

```http
GET  /p/:projectId/v1/tree/:dataset/:type?depth=2
POST /p/:projectId/v1/tree/:dataset/:type/move
POST /p/:projectId/v1/tree/:dataset/:type/delete
POST /p/:projectId/v1/tree/:dataset/:type/sync-structure
```

The body of a move:

```text
{ id, parent?, before? | after? | index?, dryRun? }
```

- **Move:** applied to both versions when you can publish, otherwise to the draft.
- **Delete:** with `"children": "reparent"`, the child pages move up one level in the same transaction. Without it, a page with child pages is refused with `409 page_has_children`.
- **Structure sync:** a [structure sync](#sync-the-structure-from-a-language) writes a large tree in several transactions.

Every parameter (large trees one level at a time, search, picker filters, one language of a translatable tree) and the answers: [HTTP API: Plugins and taxonomies](../reference/http-api/schema-and-structure.md#plugins-and-taxonomies).

## Errors and validation codes

- **`page_has_children`** (409): deleting a page that still has child pages (`details.children`). Move them first, delete them in the same request, or delete with `"children": "reparent"`.
- **`not_a_tree`** (422): a tree route on a type without the `tree` option. The hint lists the tree types.
- **`tree_cycle`** (422): moving a page under itself or one of its own child pages.
- **`tree_parent_language`** (422): moving a page of a translatable tree under a page in another language.
- **`unknown_locale`** (422): `lang`, `from` or `to` is not a project language.
- **`not_translatable`** (422): a structure sync on a tree type without `i18n: "document"`.

The translate action warns with **`tree_parent_not_translated`** (in `warnings`, not an error) when a new translation starts at the top level because its source's parent has no translation in that language yet.

Validation codes on pages, in `validation_failed` details and the Studio's issues:

- `tree_cycle`: the parent chain loops back to the page.
- `tree_max_depth`: the page or its subtree would be deeper than `maxDepth`.
- `tree_parent_language`: the parent is a page in another language (translatable trees).

See [Validation codes](../reference/validation-codes.md).
