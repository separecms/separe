---
updated: 2026-12-08
---

# Migrating from other CMSes and spreadsheets

Move content from Contentful, Strapi, Payload, Directus, Webflow, Drupal, Ghost, a static HTML site, or a spreadsheet. Flat rows go in with the CSV import, without a script. Everything else follows one pattern: extract to disk, transform to Separe documents, import in batches.

Read [Migrating to Separe](README.md) first: it has the plan, the staging dataset, verification and cutover.

**On this page**

- [Spreadsheets and CSV](#spreadsheets-and-csv)
- [JSON and NDJSON](#json-and-ndjson)
- [Other CMSes](#other-cmses)
- [What maps to what](#what-maps-to-what)
- [Rich text](#rich-text)
- [Languages](#languages)
- [With an agent](#with-an-agent)
- [Limits](#limits)

## Spreadsheets and CSV

The CSV import puts rows into one type: products, locations, team members, events. Columns map to fields by name or title. Cells convert by field type. Rows that exist are updated by a unique field, so a rerun updates instead of duplicating ([CSV import and export](../csv.md)).

1. Give the type a unique field to match on, such as a SKU:

   ```ts
   defineField({ name: 'sku', type: 'string', validation: { required: true, unique: true } })
   ```

2. Import with a dry run. Pick one way:

   - **Studio:** the type's list menu, **⋯ › Import CSV…**. Check the mapping and the errors, then **Import**.
   - **CLI:** send the file to the CSV route with `separe api`:

     ```bash
     jq -n --rawfile csv products.csv \
       '{ type: "product", csv: $csv, matchBy: "sku", dryRun: true }' \
       | npx separe api POST '/p/{project}/v1/data/upsert/migration' --data -
     ```

   - **Agents:**

     ```text
     upsert_documents {
       "type": "product", "csv": "<the CSV text>", "matchBy": "sku",
       "dryRun": true, "dataset": "migration"
     }
     ```

3. Run it again without `dryRun`.

What to know:

- Up to 1,000 rows per call. Split larger files.
- Cells: numbers (`1.5` or `1,5`), yes or no (`yes`, `no`, `true`, `1`), dates (`2026-11-24`), lists separated by `;`.
- `title.de` or `title (de)` as a column name fills one language of a localized field.
- References: a cell is a document id, or with `references` a value of the other type's field, such as an author's email.
- A real import is one transaction. Any row error writes nothing, unless you pass `skipErrors: true`.
- Documents are created as drafts. `publish: true` publishes them in the same step, with the publish permission.
- For an agent, a field the type does not have is an error of that row (`field_not_in_schema`). Deploy the schema first.

Two kinds of rows have their own import:

- **Taxonomy terms** (categories, tags, code lists): the term CSV, with parents ([Taxonomies: import and export](../taxonomies.md#import-and-export-csv--json)).
- **Redirects:** the redirect CSV ([Redirect manager](../urls-and-routing.md#redirect-manager)).

## JSON and NDJSON

**JSON records of one type**, already shaped by a script, go through the upsert route. It matches by a unique field like the CSV import:

```bash
npx separe api POST '/p/{project}/v1/data/upsert/migration' --data '{
  "type": "contact",
  "matchBy": "email",
  "dryRun": true,
  "documents": [{ "email": "ada@example.com", "name": "Ada Lovelace" }]
}'
```

**Documents of several types**, with `_id` and `_type`, go through the mutate API in batches of at most 1,000 mutations ([With your own script](README.md#with-your-own-script)). From a file:

```bash
npx separe api POST '/p/{project}/v1/data/mutate/migration?dryRun=true' \
  --data @migration/out/batch-1.json
```

The file:

```json
{
  "mutations": [
    { "createOrReplace": { "_id": "post-123", "_type": "post", "title": "Hello" } }
  ]
}
```

**One NDJSON file** (one document per line, optionally gzipped) imports as an archive, in one transaction. One import holds at most 10,000 documents. The token needs `content:write`:

```bash
npx separe-server dataset import migration/out/documents.ndjson --dataset migration --dry-run \
  --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_TOKEN"
```

The documents become drafts. `--as archive` keeps published ids published, and needs `content:publish` ([Import an archive](../../self-hosting/backups-and-migration.md#import-an-archive)).

## Other CMSes

Start from the closest pattern:

- **Contentful:** API-first, rich text as JSON. Extract with `contentful space export` (entries, assets and content types as JSON) or the Content Delivery API.
- **Strapi, Payload, Directus:** API-first. Extract with the REST or GraphQL API, or from a database dump.
- **Webflow:** collections with HTML rich text. Extract with the CMS API, or the CSV export of each collection. Flat collections can go straight into the [CSV import](#spreadsheets-and-csv).
- **Drupal:** HTML bodies. Extract with the JSON:API module, or a Views data export.
- **Ghost:** the JSON export. Posts carry HTML; newer versions also carry Lexical JSON.
- **A static HTML site:** crawl the sitemap and take the main content element of each page.

Save the extract to `migration/raw/`, and transform from there. Then the transform can run again without the old system.

## What maps to what

- **Content type, collection** → a document type.
- **Component, embedded entry, group** → a named object type, or an inline object.
- **Linked entry, relation** → a `reference`, or an array of them.
- **Dynamic zone, modular blocks** → a [page builder](../page-builder.md): an array of named objects.
- **Single type, global settings** → a singleton.
- **Enumeration** → a `string` with `options.list`.
- **Category or tag collection** → a [taxonomy](../taxonomies.md).
- **Assets** → uploaded files ([Media](README.md#media)).

Source models are often page-shaped. Redesign them around what the content is ([Content modeling](../content-modeling.md)), rather than copying them one to one.

## Rich text

- **Contentful Rich Text (JSON nodes):** walk the tree. Paragraphs and headings become blocks, marks become decorators, hyperlinks become `link` annotations, embedded entries become custom members or references, embedded assets become image members.
- **Strapi blocks, Lexical, Slate, ProseMirror JSON:** walk the tree the same way. The node kinds map one to one to Portable Text blocks, spans, marks and custom objects.
- **Markdown** (Strapi, Payload): send the Markdown string ([Markdown](markdown.md#what-the-server-converts)).
- **HTML** (Webflow, Drupal, Ghost, crawled pages): convert as for WordPress, with images, embeds and code as explicit blocks ([HTML to Portable Text](wordpress.md#3-convert-html-to-portable-text)).

Writing blocks directly is fine: Portable Text is the stored format. Missing `_key`s are generated.

```json
{
  "_type": "block",
  "style": "normal",
  "markDefs": [],
  "children": [{ "_type": "span", "text": "Hello", "marks": [] }]
}
```

## Languages

- **Locales on fields** (Contentful, Strapi i18n) become `localized: true` fields with `{ "en": …, "de": … }` values. Set the fallbacks in **Settings › Languages & URLs**.
- **One entry per locale** becomes one document per language, with `_lang` and `_translationOf` (the id of the source language's document).
- Do not copy fallback values into a language as if they were translations.

See [Localization](../localization.md).

## With an agent

Connect the agent and install the skills as in [With an agent](README.md#with-an-agent). Then ask, for example:

```text
Move our Contentful space into Separe. The export is migration/raw/contentful-export.json.

1. List the content types, their entry counts per locale, and the assets.
2. Propose Separe types for them, with localized fields for the locales, and show me the mapping.
3. Write a script that turns the entries into documents (rich text JSON to Portable Text, embedded
   entries as references), uploads the assets, and imports into the migration dataset with dry runs.
4. Import the "Store" content type, which is flat, with the CSV import instead.
5. Report counts per type and locale, and everything you could not map.
```

## Limits

- **A script does the transform** for these systems. Flat rows need none: the CSV and upsert imports take them as they are.
- **The CSV import** writes one type per call, up to 1,000 rows. Rich text cells take Markdown. Image cells take an asset id, so upload the files first.
- **Assets** behind signed or authenticated URLs must be downloaded by the script, then uploaded.
- **Not migrated:** users and their passwords, revision history, workflows and webhooks. Recreate webhooks and roles in the Studio.
