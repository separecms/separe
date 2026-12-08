---
updated: 2026-12-08
---

# Migrating from Sanity

Move a Sanity project to Separe. Port the schema code, then import a `sanity datasets export` archive as it is, assets included. Last, port the website's client code.

Most of a project carries over: the same document model with `drafts.<id>`, Portable Text, references, slugs, image hotspot and crop, asset ids, and a GROQ subset. The work is in the schema code, localization plugins and the frontend packages.

Read [Migrating to Separe](README.md) first: it has the plan, the staging dataset, verification and cutover.

**On this page**

- [1. Port the schema](#1-port-the-schema)
- [2. Export and import the dataset](#2-export-and-import-the-dataset)
- [What the import converts](#what-the-import-converts)
- [What it does not convert](#what-it-does-not-convert)
- [3. Port the website](#3-port-the-website)
- [With an agent](#with-an-agent)
- [Limits](#limits)

## 1. Port the schema

Move the types into the site's `separe.config.ts`. The shapes mostly stay ([Content modeling](../content-modeling.md)).

What changes, Sanity first:

- **Imports.** `defineType`, `defineField` and `defineArrayMember` come from `separe/schema`, not `sanity`.
- **Validation functions.** `validation: (rule) => rule.required().max(120)` becomes an object:

  ```ts
  validation: { required: true, max: 120 }
  ```

  A function throws in `defineField`.
- **`rule.custom(…)`** becomes a GROQ-lite rule, or a plugin validator for logic GROQ-lite cannot express:

  ```ts
  validation: [{
    expr: '!defined(@.endsAt) || @.endsAt > @.startsAt',
    message: 'The event must end after it starts',
  }]
  ```

- **`rule.warning()`** becomes `level: 'warning'` on the rule.
- **`hidden` and `readOnly` functions** become conditions. A conditional required field is `validation: { required: <condition> }`.

  ```ts
  hidden: { field: 'hasCta', op: '!=', value: true }
  ```

- **`initialValue` functions.** Only plain values. A function throws in `defineField`. Computed defaults go into the website or an [automation](../automations.md).
- **`icon: DocumentIcon`** (a React component) becomes a [Lucide](https://lucide.dev) icon name, such as `icon: 'file-text'`.
- **`preview: { select, prepare }`** becomes `preview: { select }`. Each value is a GROQ-lite expression, so compute there: `subtitle: 'author->name'`.
- **`components: { input: … }`** has no equivalent. Use a plugin field type or a Studio plugin if you really need it.
- **A slug's `options.source` function** becomes a field name: `options.source: 'title'`.
- **A document type used once with a fixed id** becomes `singleton: true`. The id is the type name.
- **`sanity-plugin-internationalized-array`, `localeString` objects** become `localized: true` fields.
- **`@sanity/document-internationalization`** becomes `i18n: 'document'`, with `_lang` and `_translationOf` ([Localization](../localization.md)).
- **Map input plugins** become the built-in `geopoint` field ([Maps](../maps.md)).
- **Type names with `_` or `-`** (`blog_post`) become camelCase (`blogPost`). Type names match `^[a-z][a-zA-Z0-9]{0,63}$`.
- **`structureTool({ structure })`** becomes `structure: defineStructure((S) => …)` from `separe/structure` ([Migrating from Sanity's Structure Builder](../structure.md#migrating-from-sanitys-structure-builder)).

Field types are Sanity's, plus Separe's own, such as `range`, `color`, `country`, `time`, `link`, `embed`, `user`, `message` and `json` ([Schema reference](../../reference/schema.md)).

Deploy before the import. Without the schema, documents fail with `unknown_type`, and fields show up as `unknown_field` warnings:

```bash
npx separe schema diff
npx separe schema deploy
```

## 2. Export and import the dataset

1. Export the dataset with the Sanity CLI:

   ```bash
   npx sanity@latest datasets export production production.tar.gz
   ```

2. Import the archive as it is, with a dry run first. Separe recognises a Sanity archive. `--as archive` keeps published documents published and drafts as drafts.

   ```bash
   npx separe-server dataset import production.tar.gz --dataset migration --as archive --dry-run \
     --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_TOKEN"
   ```

3. Read the plan, then run the same command without `--dry-run`.

The target token needs `content:write`, `content:publish` and `assets:write`. Without `--url`, `--project` and `--token`, the command works on this machine's data directory. Stop the server first.

The same import in other ways:

- **Studio:** **Import** (at the top of the Content pane, or **Settings › Data › Export / Import**) takes a Sanity `.tar.gz`, with the plan first. Choose **As in the archive**.
- **HTTP:**

  ```bash
  curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/import/migration?as=archive&dryRun=1" \
    -H "Authorization: Bearer $SEPARE_TOKEN" \
    --data-binary @production.tar.gz
  ```

- **Agents:** `import_archive` with `dryRun: true` first, then the same call with `confirm: true` instead. It takes a public `url`, or `base64` up to 20 MB.

  ```text
  import_archive { "url": "https://files.example.com/production.tar.gz", "dataset": "migration", "as": "archive", "dryRun": true }
  ```

The options are those of every [archive import](../../self-hosting/backups-and-migration.md#options):

- **`--conflict`**: what to do with ids that exist.
  - `skip` (the default) leaves them alone. Use it for a delta run.
  - `overwrite` replaces them after a safety snapshot. It asks on a terminal, or takes `--yes`.
  - `newIds` gives the imported documents new ids.
- **`--as`**: `draft` (the default) imports everything as drafts to review. `archive` keeps each version. `published` publishes every valid document.
- **`--dataset`**: the target dataset. It must exist. The default is the project's default dataset.
- **`--dry-run`**: the plan only.
- **`--allow-remote-assets`**: download the assets of a `sanity datasets export --raw` archive, which keeps CDN URLs instead of files. Over HTTP it is `allowRemoteAssets=1`, for agents `allowRemoteAssets: true`.

The documents go through the write pipeline in one transaction, so each is validated against the deployed schema. The plan lists:

- every document with its status and issues;
- the renamed ids (`renamedIds`);
- the documents left out (`skipped`: system documents and release versions);
- warnings, and references to documents missing from the dataset.

## What the import converts

- **Asset fields.** `"_sanityAsset": "image@file://./images/<sha1>-<w>x<h>.<ext>"` is ingested (dimensions, LQIP, palette) and becomes:

  ```json
  "asset": { "_type": "reference", "_ref": "image-<sha1>-<w>x<h>-<ext>" }
  ```

- **Asset documents.** `sanity.imageAsset` and `sanity.fileAsset`, with `assets.json`, become `separe.imageAsset` and `separe.fileAsset` with `originalFilename`, `title`, `altText` and `description`.
- **Asset ids** stay the same, because both systems name assets by the SHA-1 of the file. An id changes only when **Settings › Media** re-encodes the file. The documents then point at the new id.
- **Drafts.** `drafts.<id>` stays `drafts.<id>`. The draft model is the same.
- **Ids with dots**, such as `category.news`, become `category-news`. Every reference is rewritten, and the report lists the renamed ids.
- **Kept:** Portable Text, references, slugs, hotspot and crop. `_createdAt` is kept when a project admin imports.
- **Not kept:** `_rev` and `_updatedAt`. The import is a new revision of each document.
- **Skipped and listed:** `system.*` and `sanity.*` documents, and `versions.*` (release versions).

## What it does not convert

- **Type names.** `_type` values are kept. A type name that is not valid in Separe (`blog_post`) must be renamed before the import: rewrite `_type` in `data.ndjson` with a small script and repack, or import the NDJSON file itself.
- **Field-level translations.** Internationalized arrays (`[{ _key: 'en', value: … }]`) and `localeString` objects are imported as they are. They fail validation against `localized: true` fields. Reshape them to `{ "en": …, "de": … }` in the NDJSON before the import, or with a migration after it (below).
- **Document internationalization.** The plugin's `language` field and `translation.metadata` documents are not mapped. Set `_lang` from `language`, and `_translationOf` on each translation to the source document's id. Then delete the metadata documents and remove their type.
- **Releases and history.** Release versions are skipped. Revision history never travels.

A migration that reshapes internationalized arrays after the import ([Migrations as code](../../self-hosting/backups-and-migration.md#9-migrations-as-code)):

```js
// migration/i18n-arrays.js: [{ _key: 'en', value }] → { en: value }
import { defineMigration, at, set } from 'separe/migrate'

const FIELDS = ['title', 'summary']
export default defineMigration({
  title: 'Internationalized arrays to localized fields',
  documentTypes: ['product'],
  migrate: {
    document(doc) {
      return FIELDS.filter((f) => Array.isArray(doc[f]))
        .map((f) => at(f, set(Object.fromEntries(doc[f].map((e) => [e._key, e.value])))))
    },
  },
})
```

```bash
npx separe-server migration run migration/i18n-arrays.js --dataset migration --dry-run \
  --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_ADMIN_TOKEN"
```

## 3. Port the website

What changes in the website's code, Sanity first:

- **`@sanity/client`** → `createClient` from `separe`. `apiHost` is your server's URL:

  ```ts
  import { createClient } from 'separe'

  export const client = createClient({
    apiHost: 'https://cms.example.com',
    projectId: 'a1b2c3d4',
    dataset: 'production',
    useCdn: true,
  })
  ```

- **`next-sanity`** (`defineLive`, `sanityFetch`, `<SanityLive />`, draft mode) → `separe/next`, and `defineLive` from `separe/next/live`, which gives `separeFetch` and `SepareLive` ([Next.js](../frameworks/nextjs.md)).
- **`@sanity/image-url`** → `createImageUrlBuilder` from `separe/image`, with the same methods.
- **`@portabletext/react`** → unchanged.
- **`defineQuery`** from `groq` or `next-sanity` → `defineQuery` from `separe`.
- **`sanity typegen generate`** → `separe typegen` ([TypeScript types](../typescript.md)).
- **`client.patch(id).set({…}).commit()`, `client.transaction()`** → the same API ([SDK](../../reference/sdk.md)).

GROQ-lite is a subset of GROQ. Check the site's queries for two things:

- **Unsupported functions.** `text::query()`, `text::semanticSimilarity()`, `sanity::*`, `diff::*`, range membership (`x in 1..5`) and `path()` globs ([Differences from GROQ](../../reference/groq-lite.md#differences-from-groq)).
- **Asset types.** They are `separe.imageAsset` and `separe.fileAsset`. A query with `_type == "sanity.imageAsset"` matches nothing.

Run each of the site's queries once:

```bash
npx separe documents query '*[_type == "post"][0..2]{ _id, title }' --dataset migration
```

## With an agent

Connect the agent and install the skills as in [With an agent](README.md#with-an-agent). Then ask, for example:

```text
Move this Sanity project to Separe. The Sanity Studio's schema is in studio/schemaTypes,
and the dataset export is migration/raw/production.tar.gz.

1. Port the schema to separe.config.ts and list every function, custom component
   and plugin that has no direct equivalent. Show me the diff before you deploy.
2. Import the archive into the migration dataset with a dry run, and show me the report.
3. Fix what the import does not convert (type names, internationalized arrays) with
   a migration, dry run first.
4. Port the website's queries and client code, and run each query once against the migration dataset.
```

## Limits

- **Functions in the schema** do not run in Separe. Validation, `hidden`, `readOnly` and previews are data.
- **Custom Studio components and document actions** have no automatic equivalent. List them, and rebuild the ones you need as plugins.
- **Sanity Functions, webhooks, Blueprints and CORS settings** do not travel. Recreate the webhooks and CORS origins in the Studio, and port Functions to [automations](../automations.md) or plugins.
- **Release versions and revision history** are not imported.
- **One import holds at most 10,000 documents and assets** (`413 too_large`). Export a larger dataset in parts, for example by type with `sanity datasets export --types`.
