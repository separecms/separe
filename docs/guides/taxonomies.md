---
updated: 2026-12-19
---

# Taxonomies and code lists

A **taxonomy** is a managed list of terms that any content type can use: categories, topics, regions, statuses, countries, product types. This guide sets one up, connects it to content, and covers managing, importing and querying its terms. For plain references between documents, read [Content modeling: References](content-modeling/fields.md#references) instead.

A taxonomy is **flat** (a code list such as countries or statuses) or **hierarchical** (Europe → Slovakia → Bratislava). It is a **document type with the `taxonomy` option**:

- Each term is an ordinary document. Terms get drafts, publishing, history, references, webhooks and export with no extra setup.
- Content types pick terms with a `reference` field (or an array of references) to the taxonomy, as in Sanity.
- Separe adds the term services on top: a tree manager, CSV import, merging with redirects, and writes by slug or code.

**On this page**

- [Define a taxonomy](#define-a-taxonomy)
- [Connect it to content: reference fields](#connect-it-to-content-reference-fields)
- [Manage terms in the Studio](#manage-terms-in-the-studio)
- [Import and export (CSV / JSON)](#import-and-export-csv--json)
- [Query terms with GROQ](#query-terms-with-groq)
- [HTTP API](#http-api)
- [Agents (MCP)](#agents-mcp)
- [Migrating existing content](#migrating-existing-content)
- [Validation errors](#validation-errors)

## Define a taxonomy

1. Add `taxonomy` to a document type in your schema (examples below).
2. Deploy the schema ([Content modeling](content-modeling/deploying.md#deploying-the-schema)):

   ```bash
   npx separe schema deploy
   ```

### A flat code list

```ts
import { defineField, defineType } from 'separe/schema'

export const country = defineType({
  name: 'country',
  type: 'document',
  title: 'Country',
  taxonomy: {},
  description: 'ISO 3166-1 countries; code is the alpha-2 code.',
  fields: [defineField({ name: 'flag', type: 'string' })],
})
```

### A hierarchical taxonomy

The demo project has two:

- **Topics** (`topic`): 19 terms in three levels, such as **Technology › Web development › Next.js** and **Content strategy › Search and SEO › Structured data**.
- **Categories** (`category`): two levels, **News › Events**, **Guides › Writing** and **Guides › Development**, and **Podcast**. Each category has a page on the website and **Content** and **SEO** tabs (see [Terms with tabs](#terms-with-tabs)).

Open **Content › Content collections › Topics** or **Categories** to see the tree manager.

```ts
import { defineField, defineType } from 'separe/schema'

export const topic = defineType({
  name: 'topic',
  type: 'document',
  title: 'Topic',
  taxonomy: { hierarchical: true, maxDepth: 3 },
  fields: [defineField({ name: 'color', type: 'color' })],
})
```

### Taxonomy options

- **`taxonomy`** (object): Makes the document type a taxonomy. `{}` is a flat code list.
- **`taxonomy.hierarchical`** (boolean, default: `false`): Terms can have a parent term.
- **`taxonomy.maxDepth`** (integer 1–20, default: no limit): Maximum number of levels, top level included. Hierarchical only.
- **`title`, `description`, `icon`** (string): As for any document type. The description is shown to editors and agents.
- **`fields`** (field list, default: `[]`): Extra fields on every term, such as a color, an icon or a second code.

Only a document type can be a taxonomy, and it cannot be a singleton.

Over MCP or HTTP, on a schema edited live, the same type is:

```json
{ "name": "topic", "type": "document", "taxonomy": { "hierarchical": true, "maxDepth": 3 }, "fields": [] }
```

### Built-in term fields

Every term has these fields. You do not declare them, and extra fields cannot reuse their names.

- **`title`** (string): Required. Localized automatically when the project has more than one locale.
- **`slug`** (slug): Required, generated from the title, unique within the taxonomy. Use it in URLs.
- **`code`** (string): Optional and unique within the taxonomy. Use it for stable keys such as ISO codes (`SK`) or status values (`in-review`).
- **`description`** (text): Optional. Localized like `title`.
- **`parent`** (reference): Hierarchical taxonomies only. Points at another term of the same taxonomy. Cycles are rejected.
- **`order`** (number): Position among siblings. The Studio sets it when you drag terms.

### Terms with tabs

A taxonomy can have tabs (`groups`), like any document type. The built-in term fields go on its default tab: the group with `default: true`, else the first group. Put the extra fields on the tabs you want.

The demo's categories have a page on the website, so they have **Content** and **SEO** tabs like posts. The title, slug, description and parent are on **Content**:

```ts
defineType({
  name: 'category',
  type: 'document',
  taxonomy: { hierarchical: true, maxDepth: 2 },
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  fields: [
    defineField({ name: 'color', type: 'color', group: 'content' }),
    defineField({ name: 'seo', type: 'seo', group: 'seo' }),
  ],
})
```

<a id="connect-it-to-content-terms-fields"></a>

## Connect it to content: reference fields

Pick one term with a `reference` to the taxonomy, several with an `array` of references:

```ts
defineField({
  name: 'topics',
  type: 'array',
  of: [defineArrayMember({
    type: 'reference',
    to: [{ type: 'topic' }],
    options: { allowCreate: true },
  })],
  validation: { max: 5 },
}),
defineField({ name: 'country', type: 'reference', to: [{ type: 'country' }] }),
```

The Studio shows the term picker for references to a taxonomy. Its options go on the reference:

- **`options.allowCreate`** (boolean, default: `false`): Editors can create a missing term from the picker.
- **`options.leafOnly`** (boolean, default: `false`): Only terms without children can be picked. Hierarchical taxonomies only.
- **`options.filter`** (string): Narrows the picker with a GROQ-lite condition, as for any reference.

Limit the number of terms with `validation: { max }` on the array, and require one with `validation: { required: true }`.

### Stored values

Terms are stored as standard references, so everything that works with references works with terms:

```json
"country": { "_type": "reference", "_ref": "country-sk" },
"topics": [
  { "_type": "reference", "_ref": "topic-nextjs", "_key": "a1b2c3d4" },
  { "_type": "reference", "_ref": "topic-css", "_key": "e5f6g7h8" }
]
```

### Writing terms: ids, slugs or codes

Agents and API clients do not need to look up term ids first. Write the term's code or slug:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "actions": [{ "actionType": "sanity.action.document.create",
        "attributes": { "_type": "post", "title": "Hello", "topics": ["nextjs", "css"], "country": "SK" } }] }'
```

- A reference to a taxonomy accepts a term **id**, **code** or **slug**. Send it as a string, or as `{ "code": "SK" }` or `{ "slug": "nextjs" }`.
- The server normalizes the value to a reference and drops duplicates.
- It matches in this order: exact id, then code, then slug, then the code ignoring case.
- If a term was merged and kept as a redirect, its old slug and code resolve to the term it was merged into.

## Manage terms in the Studio

Taxonomies have their own **Taxonomies** folder in the default Structure of the Content area. Selecting one opens the **tree manager**, and selecting a term opens it in the normal editor on the right.

- **Add a term**: click **New**, type a title and press Enter. The row stays open so you can add the next term right away.
- **Add a child term**: click **+** on a row, or choose **Add child term** from the row menu.
- **Rename a term**: double-click the title, or press F2. Enter saves and Esc cancels. The slug does not change, so URLs stay stable.
- **Reorder or nest**: drag the handle. Drag sideways to change the depth.
- **Find a term**: type in **Filter terms**. Matches stay visible together with their parents.
- **See where a term is used**: click the usage count next to the term. It lists the documents, with links.
- **Merge two terms**: choose **Merge into…** from the row menu.
- **Delete a term**: choose **Delete…**. A term that is in use, or that has children, opens the merge dialog instead.

Keyboard shortcuts in the tree:

| Key | Action |
|---|---|
| ↑ ↓ / Home End | Move the focus |
| → ← | Expand or collapse a term (or move to its first child or its parent) |
| Enter | Open the term in the editor |
| F2 | Rename |
| Alt + ↑ ↓ | Move the term among its siblings |
| Alt + → ← | Indent (make it a child of the term above) or outdent |
| Delete | Delete or merge |

With `content:publish`, structural changes (order, parent, rename) apply to the published term right away. Without it, they are saved as drafts.

### Large taxonomies

Up to 1,000 terms, the Studio loads the whole tree at once. A larger taxonomy, such as a product catalogue or a list of all municipalities, loads **one level at a time**: the top-level terms first, then the children of each term you open. The footer says "Levels load on demand".

In a large taxonomy:

- **Filter terms** searches every term on the server: titles in every language, codes and slugs. It shows the first 100 matches with their parents.
- **Expand all** is not offered.
- The merge dialog and the term picker search on the server as well.
- Selected terms in a picker are looked up by id, so their chips and breadcrumbs show without loading the tree.

### Merging terms

Merging moves everything from one term to another in **one atomic transaction**:

- Every reference to the old term is rewritten to the new one. This covers published documents and drafts in every content type.
- Documents that had both terms keep only one.
- Child terms move under the new term.
- The old term is then **deleted**, or **kept as a redirect**. A redirect is a hidden alias that keeps its slug and code, so old URLs and API writes still resolve.

Before you confirm, the dialog shows how many documents and child terms will change.

### The term picker in the editor

A reference (or an array of references) to a taxonomy opens a searchable tree:

- Selected terms show as chips with their breadcrumb (`Technology / Web development / Next.js`).
- When the search box is empty, you browse the tree. ← and → fold branches. When you type, you get flat matches with breadcrumbs.
- With `options.allowCreate`, type a new title and choose **Create "…"**. To create the term under an existing parent, type `Parent / New term`. When you have publish rights, the new term is published straight away, so the document you are editing can be published too.
- With `options.leafOnly`, terms that have children can be expanded but not picked.

The Studio's **Schema** screen lists taxonomies in their own group, with the built-in and extra term fields.

## Import and export (CSV / JSON)

1. Open the tree manager's **⋯** menu and choose **Import CSV / JSON…**.
2. Pick the file. The dialog runs a dry run and shows a preview.
3. Fix any errors, then import.

To export, choose **Export CSV** or **Export JSON** from the same menu.

### CSV format

A flat code list (the demo's `country` taxonomy):

```csv
code;title.en;order
SK;Slovakia;10
CZ;Czechia;20
AT;Austria;30
```

A project with more languages adds a title column per language (`title.de`).

A hierarchical taxonomy adds a `parent` column with the parent's code, slug or id. A flat taxonomy rejects that column.

```csv
code;title.en;parent;order
EU;Europe;;10
SK;Slovakia;EU;20
```

The columns:

- **`code`**: optional unique key. Rows are matched to existing terms by code first.
- **`slug`**: optional. Generated from the title when empty. It is the second matching key.
- **`title`** or **`title.<locale>`**: the term title. Use one column per locale in multilingual projects. `title_de` and `title (de)` work too.
- **`parent`**: hierarchical only. The parent's code, slug or id. The parent can appear anywhere in the same file.
- **`description`** or **`description.<locale>`**: optional.
- **`order`**: optional number.
- *extra field names*: values for the taxonomy's extra fields. Numbers and booleans are converted.

How an import works:

- The delimiter is detected automatically: comma, semicolon (common in Slovak, Czech and German Excel exports) or tab. A UTF-8 BOM is fine.
- Matched rows are **updated** and the rest are **created**. Rows that would change nothing are reported as unchanged. Locales that are missing from the file are kept as they are.
- New terms get readable ids: `<taxonomy>-<code or slug>`, for example `country-sk`.
- **Preview first.** The dialog runs a dry run and shows each row as *New*, *Update*, *Same* or *Skip*. The error report names the row and column. Typical errors are an unknown parent, a duplicate code, a missing title, an unknown locale column or a cycle.
- Nothing is written while there are errors, unless you choose **Import valid rows, skip the rest**.
- **Publish terms right away** is on by default when you have publish rights.
- Use **Template** to download a header row that matches your taxonomy and locales.

JSON import takes an array of objects with the same keys. `title` can be a string or a locale map:

```json
[{ "code": "EU", "title": { "en": "Europe", "de": "Europa" } },
 { "code": "SK", "title": { "en": "Slovakia" }, "parent": "EU" }]
```

Exports use the same format, so a file you export can be edited in a spreadsheet and imported again.

## Query terms with GROQ

Terms are documents, and the fields that pick them are references. So the usual GROQ-lite works:

```groq
// Posts with their topics
*[_type == "post"]{
  title,
  "topics": topics[]->{ "title": separe::locale(title, $lang), "slug": slug.current }
}

// Authors from one country
*[_type == "author" && country->code == "GB"]{ name }

// A code list, in order
*[_type == "country"] | order(order asc){ code, "title": separe::locale(title, $lang) }
```

Separe adds three hierarchy helpers. Each one accepts a term id, a reference, a term document, or an array of those:

- **`separe::descendants(term)`**: The ids of the term **and all its descendants**.
- **`separe::ancestors(term)`**: The ancestor documents, **root first**, without the term itself. Use it for breadcrumbs.
- **`separe::path(term, $lang?, separator?)`**: The title path, e.g. `"Technology / Web development / Next.js"`.

The hierarchy index is built once per dataset snapshot and cached, so these helpers are cheap even inside filters.

### Archive page: a topic and everything under it

```groq
*[_type == "topic" && slug.current == $slug][0]{
  _id,
  "title": separe::locale(title, $lang),
  "breadcrumbs": separe::ancestors(_id){
    "title": separe::locale(title, $lang), "slug": slug.current
  },
  "children": (*[_type == "topic" && parent._ref == ^._id] | order(order asc)){
    "title": separe::locale(title, $lang), "slug": slug.current
  },
  "posts": (*[_type == "post" && count(topics[@._ref in separe::descendants(^.^._id)]) > 0]
    | order(publishedAt desc)){
    title, "slug": slug.current, publishedAt
  }
}
```

- `count(topics[@._ref in separe::descendants($id)]) > 0` matches posts tagged with the topic or with any topic below it.
- Inside `topics[...]`, `^` is the post and `^.^` is the topic.
- A `| order(...)` inside a projection value needs parentheses: `"posts": (*[...] | order(...)){...}`.

### Other common queries

```groq
// Posts in a topic, by id, published perspective
*[_type == "post" && count(topics[@._ref in separe::descendants($topicId)]) > 0]{ title }

// A post with the full path of each topic
*[_type == "post" && slug.current == $slug][0]{
  title,
  "topics": topics[]->{ "path": separe::path(@, $lang) }
}

// The whole tree, flat: build the nesting in your app
*[_type == "topic" && !defined(mergedInto)] | order(order asc){
  _id, "title": separe::locale(title, $lang), "slug": slug.current, "parent": parent._ref
}

// Old URL of a merged term → where it went
*[_type == "topic" && slug.current == $slug && defined(mergedInto)][0].mergedInto->slug.current
```

### With sites and per-document translations

Posts can be site-scoped and translated per document (`siteScoped: true`, `i18n: "document"`). Then match the topic on the **source** documents of the site, and show each post in the visitor's language. Translations copy the topics from their source, so they do not need their own filter:

```groq
"posts": (*[_type == "post" && $site in _sites && !defined(_translationOf)
           && count(topics[@._ref in separe::descendants(^.^._id)]) > 0] | order(publishedAt desc)){
  "doc": separe::translation(_id, $lang)
}.doc[defined(slug.current)]{ _id, _lang, title, "slug": slug.current }
```

Term titles stay field-localized, so `separe::locale(title, $lang)` works for them whatever the post model is.

The Next.js example has an index page at `/topics` and an archive page at `/topics/<slug>`. In a language you add with a translated base, the archive is at a path such as `/de/themen/<slug>`. Its category pages work the same way: `/categories/guides` lists the posts in Guides, Writing and Development and links the two subcategories, and `/categories/writing` shows the breadcrumbs *Categories › Guides › Writing*. A subcategory keeps the short URL `/categories/<slug>`, because slugs are unique within a taxonomy and the URL stays the same when you move the term.

- Both pages are served by the generic route [`app/[site]/[lang]/[[...path]]`](../../examples/next-site/app/%5Bsite%5D/%5Blang%5D/%5B%5B...path%5D%5D) through the route resolver (see [URLs and routing](urls-and-routing.md)).
- The archive query using `separe::descendants` is in [`lib/queries.ts`](../../examples/next-site/lib/queries.ts).
- Both are rendered per site and language.
- Merged topics redirect to the topic they were merged into.

A term page is a page with a URL, so SEO applies to it. The demo's `topic` type has an `seo` field, and each topic its own meta title and description. To add one to your taxonomy, see [Add SEO to a taxonomy or any other type](seo.md#add-seo-to-a-taxonomy-or-any-other-type).

## HTTP API

All routes are under `/p/:projectId/v1`. Terms are ordinary documents, so `query`, `mutate` and `actions` work on them too. These routes add the operations that span many documents.

Read a large taxonomy one level at a time. `fullUpTo` answers with the whole tree when it has at most that many terms, else with the roots. `parent` answers with one level, `q` with a search:

```bash
curl "$SEPARE/p/$PROJECT/v1/taxonomies/production/topic?fullUpTo=1000" -H "Authorization: Bearer $TOKEN"
curl "$SEPARE/p/$PROJECT/v1/taxonomies/production/topic?parent=topic-technology" -H "Authorization: Bearer $TOKEN"
curl "$SEPARE/p/$PROJECT/v1/taxonomies/production/topic?q=next" -H "Authorization: Bearer $TOKEN"
```

Response to the search, trimmed. Matches have `match: true` and come with their ancestors:

```jsonc
{ "count": 19, "partial": true,
  "terms": [
    { "id": "topic-technology", "depth": 0, … },
    { "id": "topic-web-development", "depth": 1, … },
    { "id": "topic-nextjs", "depth": 2, "match": true, … }
  ] }
```

Preview an import. Drop `?dryRun=true` to run it:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/taxonomies/production/country/import?dryRun=true" \
  -H "Authorization: Bearer $TOKEN" -H "content-type: text/csv" --data-binary @countries.csv
```

Response, trimmed:

```jsonc
{ "dryRun": true, "created": 0, "updated": 0, "unchanged": 3, "skipped": 0,
  "rows": [{ "row": 2, "action": "unchanged", "id": "country-sk", … }, …],
  "errors": [], "warnings": [] }
```

Preview merging the CSS topic into Web development, keeping a redirect:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/taxonomies/production/topic/merge" \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{ "source": "topic-css", "target": "topic-web-development", "mode": "redirect", "dryRun": true }'
```

Published trees of public datasets can be read without a token, for example to build navigation menus. Pass `?perspective=published`. The default, `drafts`, needs a token.

Every route, with its parameters and answers: [HTTP API: Plugins and taxonomies](../reference/http-api/schema-and-structure.md#plugins-and-taxonomies). Merging needs `content:publish`; the other writes need `content:write`.

## Agents (MCP)

When a project has taxonomies, the MCP server adds three tools:

- **`list_terms`**: returns a taxonomy as a nested tree. `format: "flat"` adds depth, path and usage. For large taxonomies, `parent` returns one level with each term's `children` count (`""` for the roots, or a term id). `q` searches titles, codes and slugs. It returns at most 100 matches, marked `match: true`, with their ancestors.
- **`upsert_terms`**: creates or updates many terms, matched by code, then slug. Parents can be given by code or slug, in the same batch or already existing. It publishes when the token may publish (`publish: false` keeps drafts). It takes `dryRun` and `skipErrors`.
- **`merge_terms`**: merges one term into another atomically (`mode: "delete"` or `"redirect"`, `dryRun`). It needs `content:publish`.

Terms move with **`move_page`**, the tool that moves pages of a page tree:

```text
move_page { id, parent?, before? | after? | index?, dryRun? }
```

Cycles, `maxDepth` and a parent in a flat taxonomy (`not_hierarchical`) are rejected.

The schema digest that agents read lists each taxonomy with its kind and term count:

```text
- topic "Topic" (hierarchical taxonomy ≤3 levels) [19 terms]: …
```

It also says that references to a taxonomy accept a term id, slug or code. Agents can therefore write `"topics": ["nextjs"]` directly.

## Migrating existing content

### From a document type used as categories

If you already have a `category` document type with `title` and `slug`, and posts that reference it, you can migrate without rewriting any content:

1. Add the `taxonomy` option to the type. Keep the name, drop the fields that are now built in (`title`, `slug`) and keep any extra fields (such as `color`):

   ```ts
   defineType({
     name: 'category',
     type: 'document',
     taxonomy: {},
     fields: [defineField({ name: 'color', type: 'color' })],
   })
   ```

2. Leave the reference fields as they are. A `reference` (or an array of references) to `category` now opens the term picker and accepts slugs and codes on write.
3. Check the change:

   ```bash
   npx separe schema diff
   ```

   It reports `taxonomy_enabled`. It may flag the built-in rules as tightened, for example the 200-character limit on `title`. Its impact table shows whether any existing category fails them.
4. Fill in any missing slugs, then deploy:

   ```bash
   npx separe schema deploy
   ```

### From a string field with a fixed list

For a field like this one:

```ts
defineField({ name: 'status', type: 'string', options: { list: ['draft', 'review', 'done'] } })
```

1. Create a flat taxonomy, for example `workflowStatus`, and deploy it. Import the values with a `code` column (`draft`, `review`, `done`).
2. Add a new field next to the old one and deploy:

   ```ts
   defineField({ name: 'workflowStatus', type: 'reference', to: [{ type: 'workflowStatus' }] })
   ```

3. Copy the values with one patch-by-query mutation per value. References to a taxonomy accept codes, so you can set the code directly:

   ```json
   { "mutations": [{ "patch": {
     "query": "*[_type == \"task\" && status == \"review\"]",
     "set": { "workflowStatus": "review" } } }] }
   ```

4. Update your queries: `status` becomes `workflowStatus->code`. Then remove the old field from the schema and deploy.

### From free-form tags (`array` of strings)

1. Collect the distinct values:

   ```groq
   array::unique(*[_type == "post"].tags[])
   ```

2. Import them with `upsert_terms` or CSV. Use the tag as the `code`.
3. Add an array of references to the taxonomy.
4. Copy each post's tags into it as codes, such as `"topics": ["nextjs", "css"]`. Codes are resolved to references on write.

## Validation errors

- **`term_cycle`** (path: `parent`): The parent is the term itself or one of its descendants. The message shows the chain (`tech → web → css`).
- **`max_depth`** (path: `parent`): The term, or a term below it, would end up deeper than `maxDepth`.
- **`term_not_leaf`** (path: the reference): `options.leafOnly` is set and the picked term has children.
- **`reference_missing`** (path: the reference): No term matches the id, slug or code. A warning on drafts, an error on publish.
- **`min` / `max`** (path: the array): Too few or too many terms.

Drafts can be saved with these problems, so editors do not lose work. Publishing is blocked until they are fixed.

## See also

- [Schema reference](../reference/schema.md)
- [GROQ-lite reference](../reference/groq-lite.md)
- [Next.js example](../../examples/next-site)
