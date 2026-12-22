---
updated: 2026-12-22
---

# Structure: design the Studio navigation

The **Structure** is the navigation of the Studio's *Content* area, as in Sanity's Structure Builder. Set up a custom one when the default list of types no longer fits how editors work, for example to group content in folders or to give editors a "Needs review" list with a counter.

By default the Structure lists your singletons and document types. A custom Structure has folders, filtered lists, single documents, lists that generate themselves from your data, live counters, dividers and links, nested as deep as you like. You write it in code with `defineStructure()` next to your schema, and one deploy saves both. For the schema itself, read [Content modeling](content-modeling.md).

**On this page**

- [Quick start](#quick-start)
- [Concepts](#concepts)
- [Structure in code: `defineStructure`](#structure-in-code-definestructure)
- [Item kinds](#item-kinds)
- [Filters and parameters](#filters-and-parameters)
- [Dynamic items](#dynamic-items)
- [Badges](#badges)
- [Visibility: roles and sites](#visibility-roles-and-sites)
- [Inspect the structure](#inspect-the-structure)
- [Editing the structure](#editing-the-structure)
- [Recipes](#recipes)
- [Problems and stale items](#problems-and-stale-items)
- [Migrating from Sanity's Structure Builder](#migrating-from-sanitys-structure-builder)
- [The default structure](#the-default-structure)
- [Pinned types](#pinned-types)
- [Reference](#reference)

## Quick start

1. Add a `structure` to your site's `separe.config.ts`:

   ```ts
   // separe.config.ts
   import { defineConfig } from 'separe/schema'
   import { defineStructure } from 'separe/structure'
   import schema from './schema.ts'

   export default defineConfig({
     projectId: 'a1b2c3d4',
     api: { url: 'https://cms.example.com', tokenEnv: 'SEPARE_SCHEMA_TOKEN' },
     schema,
     structure: defineStructure((S) =>
       S.list().title('Content').items([
         S.document().schemaType('siteSettings').title('Settings').icon('settings'),
         S.documentTypeListItem('page').title('Pages'),
         S.listItem().id('collections').title('Content collections').icon('library').child(
           S.list().items([
             S.documentTypeList('post').title('Blog posts'),
             S.documentTypeListItem('author').title('Authors'),
           ]),
         ),
         S.divider(),
         S.link().title('Web').url('https://example.com').icon('globe'),
       ]),
     ),
   })
   ```

2. Check it and deploy it with the schema:

   ```bash
   npx separe schema diff     # "Structure: 5 top-level item(s), valid, will be updated."
   npx separe schema deploy   # deploys the schema, then the Structure (same schema:write token)
   ```

   The count includes dividers. Without `structure` in the config, the deploy sets the [default Structure](#the-default-structure), and the plan says so:

   ```text
   Structure: the default (generated from the schema), 3 top-level item(s), valid, up to date.
   ```

3. Open **Content** in the Studio. The first pane shows:

   ```text
   Settings
   Pages
   Content collections    ›
   ───────────────
   Web                    ↗
   ```

4. Open **Content collections**. A second pane lists **Blog posts** and **Authors**. Open one, pick a document, and it opens in the editor. The URL follows along: `/content/collections/post/<id>`.

**Settings › Structure** in the Studio shows a preview of the deployed Structure and its JSON ([Inspect the structure](#inspect-the-structure)).

The demo project (`npm run demo`) ships with a Structure like this one.

Form submissions are read in the **Submissions** screen in the sidebar, not in the Structure. A custom Structure can still add a folder of them ([recipe](#a-submissions-folder-3-levels)).

## Concepts

- **A tree.** A Structure is a tree: `{ "title": "Content", "items": [ ... ] }`. Each item has a `kind`. `defineStructure` builds this tree. The item kinds below show the JSON it compiles to.
- **Panes.** Opening an item opens a pane to its right. A folder opens a list of items, a document list opens documents, and a document opens the editor. Older panes collapse to slim strips, so the editor keeps its room ([Panes](studio/lists-and-views.md#panes)). On a phone, one pane shows at a time, with a back button.
- **Paths.** Every navigable item has an `id`, which is its URL segment. Ids must be unique among siblings. When you leave the id out, it defaults to the type name (type items), the document id (document items) or a slug of the title (`Form submissions` → `form-submissions`).
- **Server-side resolution.** The Studio sends the current path to the server. The server expands dynamic items, applies role, site and permission rules, computes badge counts and returns the panes in one response ([Endpoints](#endpoints)).
- **Type links work everywhere.** `/content/<type>/<id>` links (from the ⌘K palette, references, the dashboard) redirect to the place where that type lives in your Structure.

## Structure in code: `defineStructure`

```ts
// structure.ts
import { defineStructure } from 'separe/structure'

export default defineStructure((S) =>
  S.list().title('Content').items([
    S.document().schemaType('siteSettings').title('Settings').icon('settings'),
    S.documentTypeList('page').title('Pages').icon('file-text'),
    S.listItem().title('Content collections').icon('library').child(
      S.list().items([
        S.documentTypeList('post').title('Blog posts')
          .defaultOrdering([{ field: 'publishedAt', direction: 'desc' }]),
        S.documentTypeListItem('author').title('Authors'),
        S.documentTypeListItem('category').title('Categories'),
      ]),
    ),
    S.listItem().id('review').title('Needs review').icon('list-checks')
      .badge({ from: 'drafts', tone: 'accent' })
      .child(S.list().items([
        S.documentList().id('drafts').title('Never published').schemaType('post')
          .filter('!defined(publishedAt)')
          .badge({ tone: 'accent' }),
        S.dynamic().id('by-author').title('By author')
          .fromQuery('*[_type == "author"]{ "value": _id, "title": name }')
          .child(S.documentTypeList('post').icon('user').filter('author._ref == $value')),
      ])),
    S.divider(),
    S.link().title('Web').url('https://example.com').icon('globe'),
  ]),
)
```

How the builders work:

- `defineStructure` returns the plain JSON tree.
- Builders are immutable: each call returns a copy.
- Builders report mistakes with a path, such as `S.listItem() needs .child(...) or .schemaType(...) (at items[3])`.
- You can mix builders and JSON items in `items([...])`.
- `defineStructure` takes a builder function, a root `S.list()`, an array of items or a JSON tree.

What each builder compiles to:

- **`S.list().title().items([...])`**: the root, or a `group` when nested.
- **`S.listItem().title().icon().child(x)`**: `x`, with the list item's title, id and icon. Without an id, a folder or a filtered list gets a slug of the title. `.schemaType('t')` without a child is a type list.
- **`S.documentTypeList('t')`** and **`S.documentTypeListItem('t')`**: `type`. They take `.filter()`, `.params()`, `.defaultOrdering()` and `.initialValues()`.
- **`S.documentList()`** with `.schemaType('t')` or `.types([...])`, plus `.filter()`: `list`.
- **`S.document().schemaType('t').documentId('id')`** (also `S.editor()`): `document`.
- **`S.dynamic()`** with a source and `.child(template)`: `dynamic`. It is inline, or a folder when used as a list item's child or with `.display('folder')`. It also takes `.limit()`. The sources:

  ```ts
  S.dynamic().distinct(type, field, { titleField })
  S.dynamic().fromQuery(q, params)
  S.dynamic().fromTaxonomy(name)
  S.dynamic().fromSites()
  ```

- **`S.divider()`**, **`S.link().url()`**, **`S.tool(plugin, tool)`**: `divider`, `link`, `tool`.
- **`...S.documentTypeListItems({ exclude })`**: `documentTypes`.

Every builder also has `.id()`, `.badge()`, `.roles()`, `.hiddenFor()`, `.sites()` and `.description()`. A divider keeps only its title and the three visibility ones.

### Deploying it

1. Put it in `separe.config.ts` as `structure` (see [Content modeling](content-modeling/deploying.md#the-structure-deploys-with-it)):

   ```ts
   import { defineConfig } from 'separe/schema'
   import structure from './structure.ts'
   import schema from './schema.ts'

   export default defineConfig({
     projectId: 'a1b2c3d4',
     api: { url: 'https://cms.example.com' },
     schema,
     structure,
   })
   ```

2. Check it and deploy it:

   ```bash
   npx separe schema diff --exit-code   # exits 1 when the schema or the Structure would change
   npx separe schema deploy
   ```

- `separe schema diff` validates the Structure against the schema and prints problems with their paths.
- `separe schema deploy` saves it right after the schema, with the same `schema:write` token.
- A config without `structure` deploys the [default Structure](#the-default-structure).
- `--structure structure.ts` deploys a Structure from another file.
- `--skip-structure` leaves the stored one alone.

To get the stored Structure as JSON:

```bash
npx separe schema pull --format structure --out structure.json
```

## Item kinds

All kinds accept these properties:

- `title`
- `icon`: a [lucide](https://lucide.dev/icons) name in kebab-case, such as `"inbox"` or `"file-text"`
- `description`: the tooltip
- `badge`, `roles`, `hiddenFor` and `sites`

### `type`: all documents of a type

```json
{ "kind": "type", "type": "post", "title": "Blog posts", "icon": "pen-line",
  "ordering": [{ "field": "publishedAt", "direction": "desc" }] }
```

Optional: `filter`, `params`, `ordering`, `initialValues`. A singleton type opens its editor. The check warns and suggests a `document` item for it.

### `list`: a filtered list, across one or more types

```json
{ "kind": "list", "id": "drafts", "title": "Never published", "types": ["post", "page"],
  "filter": "!defined(publishedAt)", "badge": { "tone": "accent" } }
```

`types` limits the list and the **+ New** menu. Without it, every document type qualifies. `title` and `filter` are required. Use a `type` item for an unfiltered list.

### `group`: a folder

```json
{ "kind": "group", "id": "collections", "title": "Content collections", "icon": "library",
  "children": [ { "kind": "type", "type": "post" }, { "kind": "type", "type": "author" } ] }
```

A group needs a `title`. Groups nest up to 10 levels.

### `document`: one fixed document

```jsonc
// a singleton
{ "kind": "document", "type": "siteSettings", "title": "Settings", "icon": "settings" }
// one document of another type
{ "kind": "document", "type": "page", "documentId": "home", "title": "Home page" }
```

Singletons need no `documentId`. Every other type does.

**Per-site singletons** (`singleton: "perSite"`) follow the site switcher. With a site selected, the item opens that site's document (`siteSettings--blog`). With *All sites*, it opens one row per site.

### `dynamic`: items generated from data

```json
{ "kind": "dynamic", "id": "cities", "title": "By city",
  "source": { "distinct": { "type": "event", "field": "city" } },
  "child": { "kind": "type", "type": "event", "filter": "city == $value" } }
```

See [Dynamic items](#dynamic-items).

### `divider`

```jsonc
{ "kind": "divider" }
// with a title: a small section label
{ "kind": "divider", "title": "Archive" }
```

### `link`: an external page

```json
{ "kind": "link", "title": "Web", "url": "https://example.com", "icon": "globe" }
```

A link needs a `title`. `url` must start with `https://`, `http://`, `mailto:` or `/`. Links open in a new tab.

### `tool`: a plugin tool

```json
{ "kind": "tool", "plugin": "seo-insights", "tool": "insights", "title": "Search insights" }
```

Opens `/plugins/<plugin>/<tool>`, a Studio tool contributed by a [plugin](../extending/plugins.md).

### `documentTypes`: every other type

```json
{ "kind": "documentTypes", "exclude": ["siteSettings", "author"] }
```

Expands to one item per document type. Singletons open their editor. Handy at the end of a list as "everything else".

## Filters and parameters

A filter is a [GROQ-lite](../reference/groq-lite.md) **condition**, the part inside `*[ … ]`. Separe adds the type condition for you:

```text
_type in $_types && (<your filter>)
```

Filters run against the **drafts perspective**, so a list shows what editors see. When a draft sets `publishedAt`, the document leaves a *Never published* list right away.

```jsonc
{ "kind": "list", "id": "mine", "title": "Needs review", "types": ["post"],
  "filter": "defined(reviewer) && !defined(publishedAt)" }
// a filter with a declared parameter
{ "kind": "type", "type": "post", "filter": "$cat in categories[]._ref", "params": { "cat": "news" } }
```

Parameters available to every filter:

- values from `params`;
- `$site`: the selected site, or `null`;
- inside dynamic templates, `$value` and `$title`.

Unknown parameters are rejected when you save, with the exact path:

```text
items[4].children[0].filter: Unknown parameter $cat; declare it in "params"
```

Field names that do not exist on the listed types produce a warning.

Two more properties shape a list:

- **`ordering`** sets the default sort, such as `[{ "field": "publishedAt", "direction": "desc" }]`. Editors can still re-sort the list.
- **`initialValues`** pre-fills documents created with **+ New** from that list. A post created in a *News* list (`"filter": "$cat in categories[]._ref"`) can then get the category and stay in the list it was created in.

## Dynamic items

A dynamic item turns data into navigation. The `source` says where the values come from, and `child` is a template for the item generated for each value. A dynamic item needs an `id`. The builder takes it from the title.

```json
{ "kind": "dynamic", "id": "by-topic", "title": "Posts by topic", "display": "folder",
  "source": { "taxonomy": "topic" },
  "child": { "kind": "type", "type": "post", "filter": "references($value)" } }
```

The sources:

- **`{ "distinct": { "type", "field", "titleField"? } }`**: distinct values of `field` in documents of `type`. Titles come from `titleField`.
- **`{ "query": "…", "params"? }`**: a GROQ query returning values, or objects `{ value, title?, icon? }`. `_id` and `name` work too.
- **`{ "taxonomy": "topic" }`**: one item per term of a [taxonomy](taxonomies.md), sorted by `order`, then title.
- **`{ "sites": true }`**: one item per [site](multisite.md).

In the `child` template, `$value` and `$title` are **replaced in text** (titles, ids, initial values, parameter values) and **passed to filters as parameters**. A string that is exactly `"$value"` keeps the value's type, so numbers stay numbers.

The template may be a `type`, `list`, `document` or `group` item. A generated group can contain further items, including another dynamic item.

- `display: "inline"` (default): the generated items appear in place, under the dynamic item's `title` as a small label. For example, per-author lists next to *New* and *All*.
- `display: "folder"`: one folder, titled with the dynamic item's `title`, that contains the generated items.
- `limit`: at most this many items (default 50, max 200).

Generated ids are slugs of the values (`new-york`), made unique when two values slug to the same id. Set `child.id` (such as `"form-$value"`) to choose your own.

## Badges

A badge is a live counter next to an item.

```jsonc
// documents in this list (type and list items)
"badge": "count"
// the same, highlighted
"badge": { "tone": "accent" }
// the list's documents that also match (type and list items)
"badge": { "filter": "_submission.status == \"new\"", "tone": "accent" }
// a folder: the sum of these children's badges
"badge": { "from": "new", "tone": "accent" }
// any count
"badge": { "query": "count(*[_type == \"contact\" && _submission.status == \"new\"])" }
```

A badge takes one of `filter`, `from` and `query`.

- **`count`** counts what the list shows, with filter, site and permissions included.
- **`filter`** counts the subset of the item's own list that also matches the condition, with the same site filter and permissions. For example, the new submissions of one form.
- **`from`** (folders only) adds up the badges of the named child items: one id or an array. A folder's badge then always agrees with what it contains, for every site and role.
- **`query`** is any GROQ-lite expression returning a number. An array is counted. It can use `params`, `$site`, and `$value`/`$title` in templates. It does not narrow to the selected site by itself. Prefer `from` and `filter` when the count mirrors a list, and use `query` for documents and for counts no list shows.
- **`tone`**: `default`, `accent`, `success`, `warning` or `danger`. Accent and danger badges turn neutral at zero, so they only draw attention when there is something to look at.

Badges are computed on the server and cached per dataset revision. Any write to the dataset invalidates them. The Studio refreshes them after edits and once a minute.

## Visibility: roles and sites

```jsonc
{ "kind": "group", "id": "admin", "title": "Admin", "roles": ["owner", "admin"], "children": [ … ] }
{ "kind": "type", "type": "contact", "hiddenFor": ["viewer"] }
{ "kind": "type", "type": "post", "sites": ["blog"] }
```

- **`roles`**: only members with one of these roles see the item. Built-in roles are `owner`, `admin`, `developer`, `editor`, `contributor` and `viewer`. [Custom roles](access-control.md) match by id or by name. API tokens have the role `token`.
- **`hiddenFor`**: members with one of these roles do not see it.
- **`sites`**: shown only while one of these sites is selected in the site switcher. Always shown with *All sites*.

Visibility shapes navigation. It is not a permission. **Permissions always apply on top**:

- The resolve endpoint needs a session or token with `content:read` on the dataset. Anonymous requests are rejected, even for public datasets.
- Types a principal cannot read (a custom role's read scope, or private types) disappear from the Structure. Their items are removed, and folders that only contained them are hidden. Badge queries and dynamic sources run on a view of the dataset without those types, so counts never leak them.
- Site-scoped lists and their counts narrow to the selected site (`$site in _sites`).

## Inspect the structure

**Settings › Structure** explains what is deployed and lets you explore it the way editors will see it.

- **Source.** Where the Structure comes from: deployed from code, edited live, or the default generated from the schema. It also shows the version, when it was last deployed, and who deployed it and how. **Defined in code** shows how to write one.
- **Preview.** An interactive copy of the Content desk, resolved on the server with real dynamic items, badge counts, your role and the selected website. Nothing here edits content.
  - Click an item to drill in. Folders open their list, document lists show their first documents with the total, and singletons show whether the document exists yet.
  - The breadcrumb and **Back** go up.
  - Keyboard: `↑`/`↓`/`Home`/`End` move between rows, `Enter` opens, `Backspace` or `Escape` goes back.
- **Inspector.** Next to the preview (below it on phones), everything about the selected item. **Open in Content** opens exactly that place in the desk. It shows:
  - the kind, desk path, id, JSON path and icon;
  - the document types, linked to Schema, and the live document count;
  - the GROQ filter it runs with its parameters, the ordering and the initial values;
  - the badge definition and the dynamic item that generated it;
  - roles and websites;
  - the JSON fragment and the builder code that produces it, such as `S.documentTypeListItem('post').title('Posts')`.
- **JSON.** The whole tree in three forms. Copy and download each.
  - A foldable view with search (`Enter` for the next match), **Expand all** and **Collapse all**. The selected item is highlighted and scrolled into view. **Preview** on any item in the tree selects it in the preview.
  - Text.
  - **Builder code**: a `defineStructure((S) => …)` you can paste into `separe.config.ts`.
- **Checks.** The validator's problems and warnings: unknown types, duplicate ids, invalid filters, unknown fields or websites. Also the coverage: how many document types are reachable from Content, which ones are not (with links to the schema), and which items reach each type. Singletons and form types are listed apart. Form submissions are read in Submissions.

### For agents and scripts

Add `inspect=true` to the resolve request, or `inspect: true` to the `POST` body:

```http
GET /p/:pid/v1/structure/:dataset/resolve?path=…&inspect=true
```

The response then has:

- `source` on every row: the JSON path of the item that produced it, such as `items[2].children[0]`. Rows a dynamic item generates end in `….child`.
- `coverage`:

  ```text
  { documentTypes, reached: [{ type, paths }], unreached: [{ type, title?, singleton, form }] }
  ```

- every validator warning, in `warnings`.

The MCP tool `get_structure` returns `coverage` with the tree, and `source` on the rows when you pass `path`.

A list item without `types` filters across every type, so coverage does not count it.

## Editing the structure

The Structure has the same owner as the schema ([Content modeling](content-modeling/deploying.md#owner-code-or-live)). With the owner `code`, change it in `separe.config.ts` and deploy it ([Deploying it](#deploying-it)). Every other write answers `409 schema_managed_in_code`.

### In the Studio

**Settings › Structure** shows the Structure in use ([Inspect the structure](#inspect-the-structure)). Its JSON is read-only while the schema is managed in code.

While the schema is **edited live**, admins can edit the JSON there. That is a project without a repository: see [Other ways to change the schema](content-modeling/deploying.md#owner-code-or-live).

- The preview and the inspector follow your unsaved changes.
- Validation runs on the server as you type, with exact paths under **Checks**.
- **Save** is versioned. If someone saved in the meantime, you get a conflict instead of overwriting their change.
- **Reset to default** goes back to the generated Structure. The custom one stays in the version history.

### Over HTTP

Read the Structure. The answer has `source` (`custom` or `default`), the version and the tree:

```bash
curl -H "Authorization: Bearer $TOKEN" "$SEPARE/v1/projects/$PROJECT/structure"
```

Read what an editor sees at a path (needs `content:read`):

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$SEPARE/p/$PROJECT/v1/structure/production/resolve?path=collections/post&site=main"
```

Response, trimmed:

```jsonc
{ "source": "custom", "version": 1,
  "panes": [
    { "id": "", "title": "Content", "items": [ … ] },
    { "id": "collections", "title": "Content collections", "items": [ … ] },
    …
  ],
  … }
```

On a live schema, an admin validates, saves and resets. `structure.json` is `{ "structure": { "items": [ … ] } }`:

```bash
# validate only
curl -X PUT -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  "$SEPARE/v1/projects/$PROJECT/structure?dryRun=true" -d @structure.json

# save; ifVersion refuses the write when someone saved in the meantime
curl -X PUT -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  "$SEPARE/v1/projects/$PROJECT/structure" -d '{ "structure": { "items": [ … ] }, "ifVersion": 3 }'

# reset to the default
curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" "$SEPARE/v1/projects/$PROJECT/structure"
```

Errors use the usual envelope, with one entry per problem (`422 invalid_structure`):

```json
{ "error": { "code": "invalid_structure", "message": "Structure has 2 problem(s)", "details": [
  { "path": "items[4].children[0].filter", "message": "Invalid GROQ-lite: Unexpected \"end of query\" (at 9)" },
  { "path": "items[2].id", "message": "Duplicate id \"collections\" among siblings (also used by items[1]); ids are URL segments and must be unique within a list" }
] } }
```

### From an agent (MCP)

- **`get_structure`** returns the tree with its `coverage` and who deployed it (`updatedAt`, `updatedBy`, `updatedVia`). With `path`, it returns the resolved panes an editor would see, each row with its JSON `source` path.
- **With the schema in code**, an agent edits `structure` in `separe.config.ts` and runs `separe schema deploy`.
- **On a live schema**, `update_structure` (admin tokens) replaces it. It takes `dryRun` and `ifVersion`. With `reset: true` it goes back to the default (`dryRun` first, then `confirm: true`).

## Recipes

### A submissions folder (3+ levels)

A folder for [form submissions](forms.md):

- Each website form is its own private type, here `contact` and `consultation`.
- Each submission keeps its status in `_submission`: `status` (new / in_progress / resolved / spam), `receivedAt` and `formTitle`.
- Call the group **Submissions**, like the Studio's Submissions screen, so editors know both show the same submissions.
- A `description` such as "Submissions from your website's forms. Work through them in Submissions." appears as its tooltip.

```ts
S.listItem().id('submissions').title('Submissions').icon('inbox')
  .badge({ from: 'new', tone: 'accent' })
  .child(S.list().items([
    S.documentList().id('new').title('New').icon('sparkles').types(['contact', 'consultation'])
      .filter('_submission.status == "new"')
      .defaultOrdering([{ field: '_submission.receivedAt', direction: 'desc' }])
      .badge({ tone: 'accent' }),
    S.divider(),
    S.documentTypeList('contact').title('Contact requests').icon('folder')
      .badge({ filter: '_submission.status == "new"', tone: 'accent' }),
    S.documentTypeList('consultation').title('Consultations').icon('folder')
      .badge({ filter: '_submission.status == "new"', tone: 'accent' }),
  ]))
```

The same as JSON:

```json
{ "kind": "group", "id": "submissions", "title": "Submissions", "icon": "inbox",
  "badge": { "from": "new", "tone": "accent" },
  "children": [
    { "kind": "list", "id": "new", "title": "New", "icon": "sparkles",
      "types": ["contact", "consultation"],
      "filter": "_submission.status == \"new\"",
      "ordering": [{ "field": "_submission.receivedAt", "direction": "desc" }],
      "badge": { "tone": "accent" } },
    { "kind": "divider" },
    { "kind": "type", "type": "contact", "title": "Contact requests", "icon": "folder",
      "badge": { "filter": "_submission.status == \"new\"", "tone": "accent" } },
    { "kind": "type", "type": "consultation", "title": "Consultations", "icon": "folder",
      "badge": { "filter": "_submission.status == \"new\"", "tone": "accent" } }
  ] }
```

To give a form a folder with its own *New* and *All* (four levels), make its item a group:

```json
{ "kind": "group", "id": "contact", "title": "Contact requests", "icon": "folder",
  "badge": { "from": "new", "tone": "accent" },
  "children": [
    { "kind": "list", "id": "new", "title": "New", "types": ["contact"],
      "filter": "_submission.status == \"new\"", "badge": "count" },
    { "kind": "type", "id": "all", "type": "contact", "title": "All" }
  ] }
```

A new form needs one more item here, deployed with the schema that adds it.

### Singletons first, then everything else

```json
{ "items": [
  { "kind": "document", "type": "siteSettings", "title": "Settings" },
  { "kind": "divider" },
  { "kind": "documentTypes", "exclude": ["siteSettings"] }
] }
```

### Editorial workflow lists

```json
{ "kind": "group", "id": "workflow", "title": "Workflow", "icon": "list-checks", "children": [
  { "kind": "list", "id": "drafts", "title": "Never published", "types": ["post"],
    "filter": "!defined(publishedAt)", "badge": "count" },
  { "kind": "list", "id": "stale", "title": "Not updated this year", "types": ["post", "page"],
    "filter": "_updatedAt < \"2026-01-01\"" }
] }
```

### One folder per site

```json
{ "kind": "dynamic", "id": "sites", "title": "Pages by site", "display": "folder",
  "source": { "sites": true },
  "child": { "kind": "type", "type": "page", "filter": "$value in _sites" } }
```

### Admin-only tools

```json
{ "kind": "group", "id": "ops", "title": "Operations", "icon": "wrench",
  "roles": ["owner", "admin"],
  "children": [
    { "kind": "type", "type": "contact", "title": "All contact requests" },
    { "kind": "tool", "plugin": "seo-insights", "tool": "insights", "title": "Search insights" }
  ] }
```

## Problems and stale items

A Structure is checked against the schema when it is deployed or saved. But the schema can change afterwards: a type is renamed or removed while the Structure still names it.

### How to fix it

In code (the usual case):

1. Edit `structure` in `separe.config.ts` so every item names an existing type.
2. Check and deploy:

   ```bash
   npx separe schema diff
   npx separe schema deploy
   ```

To make Content usable again right away, an admin can **reset to the default Structure**. This also works while the code owns the schema. In **Settings › Structure**, a dry run shows what changes first. Over HTTP, run the dry run first:

```http
DELETE /v1/projects/:pid/structure?repair=true&dryRun=true
DELETE /v1/projects/:pid/structure?repair=true
```

Agents use MCP `update_structure` with `reset: true` and `repair: true`. Repair only works while the stored Structure has problems. The next `separe schema deploy` sets the Structure from your code again.

### What happens meanwhile

- **Content skips the broken items.** A group whose items are all broken disappears. Editors see the rest. Admins see a small warning row at the top of Content ("N Structure items skipped") that links to Settings › Structure.
- **Settings › Structure lists every problem** under the preview, with its path (`items[4].children[1].type`), the message and a hint. Items that only name a missing document type are skipped in the preview too. Any other problem (a broken filter, a duplicate id) blocks the preview until it is fixed.
- **Deploys and type removals warn.** The stored Structure may point at a document type the new schema lacks. Then `separe schema deploy`, `PUT …/schema`, `DELETE …/schema/types/:name` and the MCP schema tools return the warning `structure_references_unknown_type` with the paths. A deploy that carries its own `structure` checks that one instead. The Schema screen shows the same notice under the owner banner.
- **Agents** see the problems in `get_structure` (`problems`), and over HTTP. `code` is `unknown_type` for a missing type:

  ```http
  GET /v1/projects/:pid/structure/problems
  ```

  ```text
  → { problems: [{ path, message, code, type, hint }], owner }
  ```

## Migrating from Sanity's Structure Builder

The builder API is deliberately close to Sanity's, so most `structureTool({ structure })` functions port with small edits:

1. Import from `separe/structure` instead of `sanity/structure`. Wrap the function in `defineStructure` instead of passing it to `structureTool`, and put it in `separe.config.ts` as `structure`.
2. `S.documentTypeList`, `S.documentTypeListItem`, `S.listItem().child(...)`, `S.list().items([...])`, `S.documentList().filter().params()`, `S.document().schemaType().documentId()`, `S.divider()` and `defaultOrdering` work as in Sanity. `apiVersion()` and `views()` are accepted and ignored.
3. **Filters.** Sanity filters usually repeat the type (`_type == "post" && status == "review"`). Separe adds the type condition itself. A leading `_type == "x" &&` is removed for one-type lists (`S.documentTypeList('x')`, `S.documentList().schemaType('x')`), so pasted filters keep working.
4. **Child resolvers.** Sanity lets `.child()` take a function (`(id) => S.documentList()…`) that runs in the browser. Separe resolves structure on the server, so use `S.dynamic()` with a `distinct`, `query`, `taxonomy` or `sites` source and `$value` in the template. Most "one folder per category" structures become a single call:

   ```ts
   S.dynamic().fromQuery('*[_type == "category"]{ "value": _id, title }')
   ```

5. **`S.documentTypeListItems()`** returns a placeholder that expands on the server. Spread it as usual and use `{ exclude: [...] }` instead of `.filter((li) => …)`.
6. **Context.** Sanity's `(S, context) => …` gives access to the current user and client. In Separe, use `roles` / `hiddenFor` for per-role structure and `sites` or `$site` for per-site structure. They are evaluated on the server for each request.
7. **Badges and icons.** Sanity needs custom components for counters. Here `.badge('count')`, `.badge({ filter })`, `.badge({ from })` and `.badge({ query })` are built in. Icons are lucide names (`'inbox'`) instead of React components.
8. Document views (`S.document().views([...])`) and custom React panes are not supported.

## The default structure

When a project has no custom Structure (a config without `structure`), the server generates one from the schema, in this order:

1. singletons, classic and per-site;
2. a divider;
3. every other document type, in schema order;
4. the sections that features contribute.

**With 12 document types or fewer, every type is at the root.** The sections are headings over their types, not folders: *Page*, *Post*, then **Taxonomies** over *Tag*. Twelve rows and a heading fit a small laptop's screen without scrolling. The count is the project's types, not only those a person may read, so an address is the same for everyone. **With more types, the sections are folders.**

A Structure of your own is never rearranged: its folders and its order stay as you wrote them, with any number of types.

Addresses work both ways. When a project grows past the limit or shrinks under it, a link through the folder and a link without it (`/content/taxonomies/topic/…` and `/content/topic/…`) both open the document.

Built in:

- **Taxonomies**: a *Taxonomies* section with every [taxonomy](taxonomies.md). Unfiltered taxonomy lists open the term tree manager.
- **Form types** (private types that accept submissions) are left out. Submissions are read in the Submissions screen. A custom Structure can add a folder of submissions ([recipe](#a-submissions-folder-3-levels)). While the [forms module](../self-hosting/modules.md) is off, there is no Submissions screen, and the default Structure lists the form types in a *Form submissions* section.

Server code (a plugin or a feature module) can add sections with `registerDefaultStructureContributor` from `src/structure/defaults.ts`:

```ts
import { registerDefaultStructureContributor } from '../structure/defaults.ts'

registerDefaultStructureContributor('reviews', ({ schema, project }) => {
  if (!schema.get('review')) return null
  return {
    claimTypes: ['review'],        // not listed again among the plain types
    position: 'end',               // or 'start': before the singletons
    items: [{ kind: 'group', id: 'reviews', title: 'Reviews', icon: 'star', children: [
      { kind: 'list', id: 'pending', title: 'Pending', types: ['review'],
        filter: '!approved', badge: 'count' },
      { kind: 'type', type: 'review', id: 'all', title: 'All' },
    ] }],
  }
}, { order: 300 })
```

Contributors run by `order`, lowest first. The built-in ones use 100 and 200, and the default is 500. Registering an existing name (`taxonomies` or `submissions`) replaces that contributor.

A contributed group that holds only plain types and single documents becomes a heading in a project with few types, like the built-in ones. A group with filtered lists or folders of its own stays a folder.

## Pinned types

A project admin can pin document types to the top of Content, for everyone in the project. Use it to lift the types editors open every day out of a folder.

1. Open the folder in **Content**.
2. Point at the type and open its **⋯** menu.
3. Choose **Pin to the top for everyone**.

The type shows under **Pinned**, first in Content. **Unpin from the top for everyone** in the same menu takes it back.

- The Structure does not change. The type stays in its folder too, and the pin uses that item's title, icon and order.
- The code can own the Structure: a pin is a project setting, not a part of `structure`.
- A person sees a pinned type only when they may read it and the Structure does not hide it from them.
- A type that is at the root of your own Structure keeps its place there. In the default Structure it moves up.
- At most 10 types, in the order you pin them.

Pins of your own, in the sidebar, are [another thing](studio.md#pins): they are yours alone.

Agents and scripts set the whole list. Over MCP, preview it first:

```json
{ "tool": "update_settings", "arguments": { "scope": "project", "section": "project",
  "value": { "settings": { "content": { "pinned": ["post", "page"] } } }, "dryRun": true } }
```

Over HTTP, with an admin's token:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "content": { "pinned": ["post", "page"] } } }'
```

`"pinned": null` removes every pin. A settings file carries the setting too ([Project settings](../reference/configuration.md#project-settings)).

## Reference

### Item properties

| Property | Kinds | Notes |
|---|---|---|
| `kind` | all | `group`, `type`, `list`, `document`, `dynamic`, `divider`, `link`, `tool`, `documentTypes` |
| `id` | navigable kinds | URL segment, unique among siblings (pattern below) |
| `title` | all but `documentTypes` | required on `group`, `list` and `link` |
| `icon`, `description` | navigable kinds | `icon`: lucide name, kebab-case |
| `children` | group | items |
| `type` | type, document | a document type |
| `types` | list | document types (default: all) |
| `filter`, `params` | type, list | GROQ-lite condition; parameter values |
| `ordering` | type, list | `[{ field, direction }]` |
| `initialValues` | type, list | field values for "+ New" |
| `documentId` | document | required unless the type is a singleton |
| `source`, `child`, `display`, `limit` | dynamic | see [Dynamic items](#dynamic-items) |
| `url` | link | `https://`, `http://`, `mailto:` or `/` |
| `plugin`, `tool` | tool | |
| `exclude` | documentTypes | type names |
| `badge` | navigable kinds | `"count"` (type, list) or an object, see below |
| `roles`, `hiddenFor`, `sites` | all | arrays of role ids/names and site ids |

The `badge` object is `{ query?, filter?, from?, params?, tone? }`. `filter` works on type and list items, `from` on groups. See [Badges](#badges).

An `id` matches this pattern:

```text
^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$
```

Unknown properties are warnings.

### Endpoints

Read the Structure, and resolve a path the way the Studio does:

```http
GET /v1/projects/:pid/structure
GET /p/:pid/v1/structure/:dataset/resolve?path=&site=&inspect=
```

Saving, resetting (`?repair=true`), problems, versions and the preview of an unsaved Structure: [HTTP API: Desk structure](../reference/http-api/schema-and-structure.md#desk-structure). A schema deploy carries the Structure too (`POST …/schema/deploy`, what `separe schema deploy` sends).

Limits: 1,000 items, 10 levels, 200 generated items per dynamic item.

