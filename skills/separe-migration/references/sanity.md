# From Sanity

Separe imitates Sanity, so most of a Sanity project carries over: the same document model (drafts as `drafts.<id>`), Portable Text, references, slugs, image hotspot and crop, asset ids (both name assets by the SHA-1 of the file) and a GROQ subset. The work is in the schema code (no functions), the dataset import, localization plugins and the frontend packages.

Guide: [Migrating from Sanity](../../../docs/guides/migrating/sanity.md).

## 1. Port the schema

Move the types into the site's `separe.config.ts`. Imports change from `sanity` to `separe/schema`; the shapes mostly stay.

| Sanity | Separe |
|---|---|
| `import { defineType, defineField, defineArrayMember } from 'sanity'` | `from 'separe/schema'` |
| `validation: (rule) => rule.required().max(120)` | `validation: { required: true, max: 120 }` (a function throws in `defineField`) |
| `rule.custom((value, ctx) => …)` | `{ expr: '<GROQ-lite condition>', message }`, or a plugin validator for logic GROQ-lite cannot express |
| `rule.warning()` | `level: 'warning'` on the rule |
| `hidden: ({ parent }) => !parent?.hasCta`, `readOnly: ({ document }) => …` | `hidden` / `readOnly` with a condition, e.g. `hidden: { field: 'hasCta', op: '!=', value: true }`; a conditional required is `validation: { required: <condition> }` |
| `initialValue: () => new Date().toISOString()` | a plain `initialValue` only; computed defaults go into the frontend or an automation |
| `icon: DocumentIcon` (React component) | `icon: 'file-text'` (a lucide icon name) |
| `preview: { select, prepare }` | `preview: { select }` only; each value is a GROQ-lite expression, so compute there (`"subtitle": "author->name"`) |
| `sanity-plugin-leaflet-input`, `sanity-plugin-maplibre-input` | the built-in `geopoint` map field; shapes other than one point with `options.geometry` (GeoJSON) |
| `components: { input: … }` | not supported; a plugin field type or Studio plugin if really needed |
| `options.source: (doc) => …` on a slug | `options.source: 'title'` (a field name) |
| `type: 'document'` used once with a fixed id in Structure | `singleton: true` (id = type name) |
| `sanity-plugin-internationalized-array`, `localeString` objects | `localized: true` fields |
| `@sanity/document-internationalization` | `i18n: 'document'` (`_lang`, `_translationOf`) |
| Type names with `_` or `-` (blog_post) | camelCase (`blogPost`); type names must match `^[a-z][a-zA-Z0-9]{0,63}$` |
| `structureTool({ structure })` | `structure: defineStructure((S) => …)` from `separe/structure` in the config ([Migrating from Sanity's Structure Builder](../../../docs/guides/structure.md#migrating-from-sanitys-structure-builder)) |

Then `npx separe schema diff` and `npx separe schema deploy`. Field types are Sanity's (`string`, `text`, `number`, `boolean`, `date`, `datetime`, `url`, `email`, `slug`, `reference`, `array`, `object`, `image`, `file`, `block`, `geopoint`) plus Separe's `range`, `color`, `country`, `time`, `link`, `embed`, `user`, `message`, `json` ([Schema reference](../../../docs/reference/schema.md)).

## 2. Export and import the dataset

```bash
npx sanity@latest datasets export production migration/raw/production.tar.gz
```

Import it as it is: Separe recognises a Sanity archive. This is a server command of `@separecms/server` and needs an admin token of the target project; with `--url` it runs against a remote server:

```bash
npx separe-server dataset import migration/raw/production.tar.gz --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_TOKEN" --dataset production --as archive --dry-run
npx separe-server dataset import migration/raw/production.tar.gz --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_TOKEN" --dataset production --as archive
```

The token needs `content:write`, `content:publish` and `assets:write`. Without `@separecms/server`, the same over HTTP:

```bash
curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/import/production?as=archive&dryRun=1" \
  -H "Authorization: Bearer $SEPARE_TOKEN" --data-binary @migration/raw/production.tar.gz
```

| Option | Use |
|---|---|
| `--as archive` | each version as the export has it: published documents published, drafts as drafts (the default `draft` imports everything as drafts) |
| `--conflict skip` (default) | leaves ids that exist alone (delta runs) |
| `--conflict overwrite` | replaces existing documents; takes a safety snapshot first. Asks on a terminal; without one it needs `--yes`, which you pass only after the user agreed |
| `--dataset` | the target dataset (it must exist) |
| `--dry-run` | the plan only |
| `--allow-remote-assets` | download assets of a `--raw` export that kept CDN URLs |

Each dataset is written atomically. After the import the server re-validates everything; the report lists renamed ids, skipped documents, warnings and references to documents missing from the dataset.

### What the import converts

| Sanity | Separe |
|---|---|
| `_sanityAsset: "image@file://./images/…"` | the file is ingested and becomes an `asset` reference (same id) |
| `sanity.imageAsset`, `sanity.fileAsset` | `separe.imageAsset`, `separe.fileAsset` with filename, title, alt text, description; queries that filter on `_type == "sanity.imageAsset"` match nothing until they name `separe.imageAsset` |
| `drafts.<id>` | `drafts.<id>` |
| ids with dots (`category.news`) | `category-news`, every reference rewritten |
| `system.*`, `sanity.*` documents, `versions.*` (release versions) | skipped and listed |
| `_rev`, `_createdAt`, `_updatedAt`, Portable Text, references, slugs, hotspot and crop | kept |

### What it does not convert

- **Type names.** `_type` values are kept. A type that is not a valid Separe name (blog_post) must be renamed in the archive before import: rewrite `_type` in `data.ndjson` with a small script, then repack, or import NDJSON (one document per line, optionally gzipped, is accepted too).
- **Field-level i18n.** Internationalized arrays (`[{ _key: 'en', value: … }]`) or `localeString` objects are imported as they are and fail validation against `localized: true` fields. Reshape them to `{ "en": …, "de": … }` with a migration after the import, or in the NDJSON before it.
- **Document internationalization.** The plugin's `language` field and `translation.metadata` documents are not mapped. Set `_lang` from `language`, and `_translationOf` on each translation to the source document's id, from the metadata documents; then delete the metadata documents and remove the type.
- **Releases and history.** Release versions are skipped; revision history never travels.

A reshaping migration (run as a server command, [Migrations as code](../../../docs/self-hosting/backups-and-migration.md#9-migrations-as-code)):

```js
// migration/2026-11-i18n-arrays.js: [{ _key: 'en', value }] → { en: value }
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

## 3. Port the frontend

| Sanity | Separe |
|---|---|
| `@sanity/client` `createClient({ projectId, dataset, apiVersion, useCdn })` | `createClient({ apiHost, projectId, dataset, useCdn })` from `separe` (`apiHost` is your server's URL) |
| `next-sanity` (`defineLive`, `sanityFetch`, `<SanityLive />`, draft mode) | `separe/next`, `separe/next/live` (`separeFetch`, `SepareLive`) |
| `@sanity/image-url` | `createImageUrlBuilder` from `separe/image` (same methods) |
| `@portabletext/react` | unchanged |
| `defineQuery` from `groq` / `next-sanity` | `defineQuery` from `separe` |
| `sanity typegen generate` | `npx separe typegen` |
| `client.patch(id).set({…}).commit()`, `client.transaction()` | the same API |

GROQ-lite is a subset of GROQ: `text::query()`, `text::semanticSimilarity()`, `sanity::*`, `diff::*`, range membership (`x in 1..5`) and `path()` globs are not supported ([Differences from GROQ](../../../docs/reference/groq-lite.md#differences-from-groq)). Run each query once with `npx separe documents query '<query>'`.

The client skill `separe-best-practices` covers the frontend in detail (its framework references).

## Traps

- Deploy the schema before the import, or the import's validation report is all `unknown_field` noise.
- Sanity Functions, webhooks, Blueprints and CORS settings do not travel: recreate webhooks and CORS origins (an admin, in the Studio) and port Functions to Separe automations or plugins.
- The Sanity Studio's custom components and document actions have no automatic equivalent; list them for the user.
