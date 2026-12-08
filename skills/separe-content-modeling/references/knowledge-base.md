# Knowledge bases and page trees

A handbook, internal docs, support answers or policies are **nested pages**: a document type with the `tree` option. Every page is an ordinary document (drafts, history, references, webhooks); the type gets a built-in `parent` (a page of the same type) and a hidden `order`. The Studio shows the type as a tree, the editor shows breadcrumbs and child pages, the assistant and MCP agents search and read it.

Guide: [Knowledge base](../../../docs/guides/knowledge-base.md).

## Which model

| Need | Model |
|---|---|
| Pages nested under pages (Notion-style), editors reorder and move them | one document type with `tree: { maxDepth? }` |
| Classifying other content (topics, regions, product types) | a [taxonomy](taxonomies.md), not a tree |
| Website pages with nested URLs (`/about/team`) | a `page` type with a `parent` reference and a permalink (`/{path}`); add `tree` when editors also want the tree view |
| A flat list of articles grouped by section | a `section` reference (or a taxonomy) on the article, no tree |

## Define it

```ts
export const kbPage = defineType({
  name: 'kbPage',
  type: 'document',
  title: 'Handbook',
  icon: 'book-open',
  tree: { maxDepth: 4 },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'summary', type: 'text', description: 'One or two sentences; search shows it as the snippet.' }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
    defineField({ name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'kbPage' }] }] }),
  ],
})
```

- Do not declare `parent` or `order`: they are built in (and refused as own field names). `orderable: false` drops `order` and sorts siblings by title.
- `maxDepth` (1–20) keeps the tree navigable; three or four levels is plenty for most handbooks.
- Links between pages are references, never URLs: they survive renames and moves.
- A short `summary` (or `description`) field makes search results and citations much better.
- Not with `taxonomy` or `singleton`.
- Translate pages with localized fields (one tree) or with `i18n: "document"` (one tree per language, as in WordPress): a page's parent is a page in its own language (`tree_parent_language`), a new translation goes under the translation of its source's parent, and the Studio's **Sync structure…** (or `POST …/tree/<dataset>/<type>/sync-structure`) copies one language's structure onto the translations. `translationSync: true` makes moves in the default language follow.
- Keep an internal knowledge base private: a **private type** (`visibility: 'private'`) next to public content, as the demo's handbook in `production`, or a **private dataset**. Access follows the reader's role, also for the assistant and agents; tokens read a private type only when their `types.read` names it.
- To share some pages publicly (help articles from an internal base), add `perDocumentVisibility: true` to the private type: pages stay private by default and editors make pages public. A page without its own setting inherits from its parent pages, so sharing a section shares the pages below it, and images uploaded into a page become public with it. A public page under a private parent has no URL, so share the parents too ([Inheritance in page trees](../../../docs/guides/access-control/private-content.md#inheritance-in-page-trees)).

## Notion-style pages

Add `editor` when the pages should read like Notion: a cover, an emoji icon, a large title, properties at the top and the body full width, with table, board, list, gallery, calendar, timeline, map, chart and record views of the type (every type's document list has those views too) ([Notion-style pages](../../../docs/guides/notion-style-pages.md)).

```ts
export const note = defineType({
  name: 'note',
  type: 'document',
  tree: { maxDepth: 6 },
  editor: { mode: 'document', properties: ['status', 'owner', 'tags'], icon: true, cover: true },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'status', type: 'string', options: { list: ['todo', 'doing', 'done'] } }),
    defineField({ name: 'owner', type: 'user' }),
    defineField({ name: 'tags', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
  ],
})
```

- `title` (a string field, default `title`), `body` (a Portable Text field, default the first) and `properties` (fields, in order; default every other visible field) pick what goes where. Properties are ordinary fields: fieldsets, groups and validation still apply.
- `icon` and `cover` add built-in fields; do not declare fields with those names while the flag is on.
- Every property is a field of the type. A value only some pages have is a field the others leave empty: the page hides empty properties.
- `mentions: true` lets the body mention (`@`) and link any document; `{ to: [{ type: 'post' }] }` names the types. See [Connected pages](#connected-pages). People can be mentioned in a `mode: 'document'` body by default (`{ people: false }` turns that off).
- A `string` with `options.list` or a `boolean` property gives the type a default board view.
- Not for singletons, taxonomies or form types. `mode: 'form'` keeps the normal editor and still adds the built-in fields.

## Connected pages

Pages should link each other as data, not as pasted URLs ([Connected pages](../../../docs/guides/notion-style-pages/connected-pages.md#connected-pages)):

| Need | Model |
|---|---|
| Mention a page, a post or an author inline, with a title that follows renames | `editor: { mentions: true }`, or `{ type: 'mention', to }` in the `of` of the body's `block` member |
| Mention a team member who gets notified (`@Mira`) | on by default in Notion-style bodies; elsewhere `{ type: 'mention', people: true }` (add `to` for documents too) |
| Link a phrase to another document | `options: { links: { internal: { to } } }` on the `block` member (`mentions: true` sets it too) |
| A relation that shows on both documents | `inverse: { name, title }` on the reference field; the target type gets a computed field, nothing is stored there |
| A relation only some pages need | a reference field (or array of references) the other pages leave empty |
| "What links here" | nothing to model: every document has backlinks (`GET …/data/backlinks/<dataset>/<id>`) |

- A mention stores the document id only (`{ _type: 'mention', _ref, _weak: true }`); a link to a document is the annotation `{ _type: 'link', kind: 'internal', reference }`. Both are weak references: they never block a delete.
- In Markdown: `@[Title](doc:<id>)` and `[text](doc:<id>)`, with `#<block key>` for one block. A person: `@[Name](user:<id>)`, stored as `{ _type: 'mention', user }` (the id only) ([Mentions of people](../../../docs/guides/notion-style-pages/connected-pages.md#mentions-of-people)).
- `inverse` needs a top-level reference field (or array of references) of a document type, not localized; its name may not clash with a field of the target.
- Do not add a second reference field on the target to "mirror" a relation: two fields drift apart. Use `inverse`.

## Synced blocks

The same content in many pages (support contacts, a disclaimer), edited once, as Notion's synced blocks:

```ts
defineType({ name: 'snippet', type: 'document', visibility: 'private', fields: [defineField({ name: 'title', type: 'string' }), defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] })] })
defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }] })
```

- The block stores only `{ _type: "syncedBlock", _ref: "<original id>", _weak: true }`; readers resolve the original with their own access (`"content": @->body` on a website), so a private original never leaks.
- Each `to` type needs a rich-text field (`editor.body`, else the first one). The array needs a `block` member.
- A synced block cannot show its own page, directly or through other originals (`synced_block_cycle`).
- Unsync (Studio, MCP `unsync_block { pageId, key }`) replaces one synced block with a copy of the original's blocks; the copy is the page's own from then on.

## Rollups and formulas

Computed properties, like Notion's. Neither stores anything: the value is computed when it is read ([Rollups and formulas](../../../docs/guides/notion-style-pages/connected-pages.md#rollups-and-formulas)).

```ts
// project ← task.project (inverse: { name: 'tasks' }) gives the project a "tasks" relation to roll up.
defineField({ name: 'openTasks', type: 'rollup', title: 'Open tasks', options: { relation: 'tasks', calc: 'count', where: 'status != "done"' } }),
defineField({ name: 'points', type: 'rollup', options: { relation: 'tasks', property: 'points', calc: 'sum' } }),
defineField({ name: 'overdue', type: 'formula', options: { expression: 'openTasks > 0 && due < now()', returns: 'boolean' } }),
```

| Need | Model |
|---|---|
| A number, date or list from related documents (open tasks, total points, next due date) | `rollup`: `relation` (a reference field, an array of references or an inverse relation), `calc`, `property`, `where?` |
| A value from the document's own fields (a flag, a label, a score) | `formula`: `expression` (GROQ-lite, the document is `@`) and `returns` (`string`, `number`, `boolean`, `date`) |
| A value editors type in | an ordinary field, not a formula |

- Calcs: `count` (no property), `count_values`, `sum`, `avg`, `min`, `max` (numbers), `earliest`, `latest` (dates), `percent_checked` (booleans), `percent_empty`, `show_original` (a list).
- A formula may name the type's rollups, other formulas and inverse relations; each is computed once, however often it is named. No parameters, no `identity()`, no `*[...]`: use a rollup to read other documents.
- `now()` in a formula or a rollup's `where` is the project's time zone (`settings.timeZone`, UTC without one): `string::split(now(), "T")[0]` is the project's today. Compare a `datetime` with `dateTime(field) < dateTime(now())`.
- No rollup of a rollup: the `property` is a stored field of the related type.
- Top-level fields of document types only; not `localized`, no `validation` or `initialValue`.
- A rollup counts only what the reader may read (private types, read scopes, private documents); templates never count.
- Views filter, sort and group by them; the page editor shows their values read-only. A calendar still places documents by a stored date.
- Before deploying, try the field: `POST /v1/projects/<id>/schema/types/<type>/computed-preview` with `{ field, definition }` answers the problems (each with `code` and `hint`), the compiled `groq` and the value on one document. `separe schema diff` runs the same check (`invalid_schema` with the codes).
- Websites project the field's `groq` from the resolved schema; a query never adds it by itself.
- Changing a field to or from a rollup or formula is not breaking (nothing was stored). To keep a typed-in value, keep the stored field and add the formula next to it.

## Rules the server enforces

- No cycles (`tree_cycle`) and no page deeper than `maxDepth` (`tree_max_depth`), including the subtree of a moved page.
- Moving a page moves its child pages (they point at it).
- A page with child pages cannot be deleted (`409 page_has_children`) until they move; `POST …/tree/<dataset>/<type>/delete` with `"children": "reparent"` moves them up one level in the same transaction.
- A published page needs a published parent (a strong reference).
- In a translatable tree (`i18n: "document"`) the parent is in the same language (`tree_parent_language`).
- References to a tree type get a tree picker in the Studio (paths in results and chips); large trees (over 1,000 pages) load level by level, and `GET …/tree/<dataset>/<type>` pages with `parent`, `q`, `offset`.
