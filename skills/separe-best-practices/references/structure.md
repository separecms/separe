# The Studio's Structure

The Structure is the Studio's content navigation: which lists, folders and fixed documents editors see, in which order. Like Sanity's Structure Builder, it is code: `defineStructure` from `separe/structure` in `separe.config.ts`, deployed by `npx separe schema deploy` together with the schema. Unlike Sanity, it is resolved on the server, so role, site and permission rules hold and badge counts are computed for you.

**Jump to:** [When to write one](#when-to-write-one) · [Write and deploy](#write-and-deploy) · [Builders](#builders) · [Singletons](#singletons) · [Dynamic folders](#dynamic-folders) · [Porting from Sanity](#porting-from-sanity) · [Common mistakes](#common-mistakes)

Docs: [Structure](../../../docs/guides/structure.md) (every item kind, recipes, the endpoints).

## When to write one

| Situation | Do |
|---|---|
| A few document types, no singletons that need a fixed place | Nothing: without `structure` the default applies (singletons first, a divider, then every document type in schema order; taxonomies last, under a heading with up to 12 types and in a folder with more; form types left out, they live in Submissions). |
| Settings and pages first, collections grouped, editorial lists ("Needs review") | A custom Structure. |
| Several sites in one project | One folder per site with `.sites()` or `S.dynamic().fromSites()`. |
| Lists only some roles should see | `.roles()` or `.hiddenFor()` on the item. |

## Write and deploy

```ts
// structure.ts
import { defineStructure } from 'separe/structure'

export default defineStructure((S) =>
  S.list().title('Content').items([
    S.document().schemaType('siteSettings').title('Settings').icon('settings'),
    S.documentTypeListItem('page').title('Pages'),
    S.listItem().title('Blog').icon('library').child(
      S.list().items([
        S.documentTypeList('post').title('Posts').defaultOrdering([{ field: 'publishedAt', direction: 'desc' }]),
        S.documentTypeListItem('author').title('Authors'),
      ]),
    ),
    S.listItem().id('review').title('Needs review').icon('list-checks').badge({ from: 'drafts', tone: 'accent' })
      .child(S.documentList().id('unpublished').title('Never published').schemaType('post').filter('!defined(publishedAt)')),
    S.divider(),
    S.link().title('Website').url('https://example.com').icon('globe'),
  ]),
)
```

```ts
// separe.config.ts
import { defineConfig } from 'separe/schema'
import structure from './structure.ts'
import { schema } from './schema.ts'

export default defineConfig({ projectId: process.env.SEPARE_PROJECT_ID!, api: { url: process.env.SEPARE_URL! }, schema, structure })
```

```bash
npx separe schema diff     # validates the Structure against the schema: "Structure: 5 top-level item(s), valid, will be updated."
npx separe schema deploy   # the schema, then the Structure, with the same Developer token
npx separe schema pull --format structure --out structure.json   # export the stored Structure (e.g. one an admin edited live)
```

- A config **without** `structure` resets the project to the default Structure on every deploy. Leave a stored Structure alone with `--skip-structure`; deploy one from another file with `--structure structure.ts`.
- An invalid Structure fails with exit code `1` after the schema deployed, listing the paths (`S.listItem() needs .child(...) or .schemaType(...) (at items[3])`).
- **Settings › Structure** in the Studio previews the deployed tree and its JSON.

## Builders

| Builder | Makes |
|---|---|
| `S.list().title().items([...])` | The root, or a folder when nested |
| `S.listItem().title().icon().child(x)` | A folder or a list with its own title and id |
| `S.documentTypeList('t')`, `S.documentTypeListItem('t')` | All documents of a type (`.filter()`, `.params()`, `.defaultOrdering()`, `.initialValues()`) |
| `S.documentList().schemaType('t')` or `.types([...])` + `.filter()` | A filtered list across one or more types |
| `S.document().schemaType('t').documentId('id')` | One fixed document (opens the editor) |
| `S.dynamic()` | Items generated from data ([Dynamic folders](#dynamic-folders)) |
| `S.divider()`, `S.link().url()`, `S.tool(plugin, tool)` | A divider, an external link, a plugin's tool |
| `...S.documentTypeListItems({ exclude })` | Every other document type |

Every builder also has `.id()` (the URL segment; unique among siblings), `.badge()` (`'count'`, `{ filter }`, `{ from: 'drafts' }`, `{ query }`), `.roles()`, `.hiddenFor()`, `.sites()` and `.description()`. Icons are [lucide](https://lucide.dev) names such as `'inbox'`, not React components. Builders are immutable, and plain JSON items can be mixed in.

## Singletons

A type with `singleton: true` has exactly one document whose id is the type name. Put it first in the Structure as a fixed document:

```ts
S.document().schemaType('siteSettings').title('Settings').icon('settings')
```

With the default Structure, singletons are listed first already. Query it with `*[_id == "siteSettings"][0]`. Per-site singletons and how to model settings: the `separe-content-modeling` skill.

## Dynamic folders

Sanity's `.child((id) => …)` runs in the browser; Separe resolves the Structure on the server, so generated items use `S.dynamic()` with a source and `$value` in the child template:

```ts
S.dynamic().id('by-category').title('By category')
  .fromQuery('*[_type == "category"]{ "value": _id, title }')
  .child(S.documentTypeList('post').filter('$value in categories[]._ref'))
```

Sources: `.distinct(type, field, { titleField })`, `.fromQuery(query, params)`, `.fromTaxonomy(name)`, `.fromSites()`.

## Porting from Sanity

1. Import from `separe/structure`, wrap the function in `defineStructure`, and put it in `separe.config.ts` as `structure` instead of passing it to `structureTool`.
2. `S.documentTypeList`, `S.documentTypeListItem`, `S.listItem().child()`, `S.list().items()`, `S.documentList().filter().params()`, `S.document().schemaType().documentId()`, `S.divider()` and `defaultOrdering` work as in Sanity. `apiVersion()` and `views()` are accepted and ignored.
3. Filters may drop the leading `_type == "x" &&`; Separe adds the type condition, and pasted filters keep working.
4. Function children become `S.dynamic()` sources.
5. `S.documentTypeListItems().filter((li) => …)` becomes `S.documentTypeListItems({ exclude: [...] })`.
6. The `(S, context)` user and client become `.roles()`, `.hiddenFor()`, `.sites()` and `$site`.
7. Counters are `.badge(...)`, not custom components. Document views and custom React panes are not supported.

Details: [Migrating from Sanity's Structure Builder](../../../docs/guides/structure.md#migrating-from-sanitys-structure-builder).

## Common mistakes

| Mistake | Fix |
|---|---|
| The Structure an admin built in the Studio vanished after a deploy | The config has no `structure`, so the deploy reset it. Pull it (`npx separe schema pull --format structure --out structure.json`) and add it to the config, or deploy with `--skip-structure`. |
| Form submissions missing from the Structure | By design: they are in the Submissions screen. A custom Structure can add a folder of submissions ([recipe](../../../docs/guides/structure.md#a-submissions-folder-3-levels)). |
| A list shows every type | `S.documentList()` without `.schemaType()` or `.types()`. |
| Two items with the same `.id()` under one parent | Ids are URL segments; make them unique among siblings. |
