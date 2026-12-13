# From other sources

Separe has dedicated tooling for WordPress schemas (`separe-server migration import-acf`) and Sanity archives (`dataset import`). Every other source goes through the same script pattern: extract to disk, transform to Separe documents, import with transactions ([general](general.md), [import-scripts](import-scripts.md)). Start from the closest pattern below.

Guide: [Migrating from other CMSes and spreadsheets](../../../docs/guides/migrating/other-sources.md).

| Source | Closest pattern | Extraction |
|---|---|---|
| Contentful | API-first, rich text as JSON | `contentful space export` (JSON with entries, assets, content types) or the Content Delivery API |
| Strapi, Payload, Directus | API-first | REST or GraphQL API, or a database dump |
| Webflow | page-builder CMS, HTML rich text | CMS API (collections and items) or CSV export per collection |
| Drupal | monolithic, HTML bodies | JSON:API module, or Views data export |
| Ghost | Markdown-friendly | JSON export (posts carry HTML; Mobiledoc/Lexical in newer versions) |
| Static HTML site | HTML scraping | crawl the sitemap, extract the main content element |
| Spreadsheets, CSV | flat records | the file itself |

## Content types

Map each source content type to a Separe document type, each reusable component to a named object type, each "linked entry" field to a `reference`, and each category-like collection to a taxonomy. Source models are often page-shaped; redesign with the client skill `separe-content-modeling` rather than copying them one to one.

| Source concept | Separe |
|---|---|
| Content type / collection | document type |
| Component, embedded entry, group | named object type, or inline object |
| Linked entry, relation | `reference` (array for many) |
| Dynamic zone, modular blocks | page builder: `array` of named objects |
| Single type, global settings | singleton |
| Enumeration field | `string` with `options.list` |
| Category or tag collection | taxonomy |
| Locales on fields | `localized: true` fields |
| One entry per locale | document-level i18n (`i18n: 'document'`) |

## Rich text

| Source format | Conversion |
|---|---|
| Contentful Rich Text (JSON nodes) | walk the node tree: paragraphs and headings to blocks, marks to decorators, hyperlinks to `link` annotations, embedded entries to custom members or references, embedded assets to image members |
| Strapi blocks (JSON) | walk the JSON the same way |
| Strapi or Payload Markdown | send the Markdown string ([markdown](markdown.md)) |
| HTML (Webflow, Drupal, Ghost, scraped pages) | as for WordPress: HTML to Markdown or a Portable Text deserializer, with explicit images, embeds and code ([wordpress](wordpress.md#html-to-portable-text)) |
| Lexical, Slate, ProseMirror JSON | walk the tree; the node kinds map one to one to Portable Text blocks, spans, marks and custom objects |

Writing the blocks directly is fine: Portable Text is the stored format (`{ _type: 'block', style, children: [{ _type: 'span', text, marks }], markDefs }`); missing `_key`s are generated.

## Locales

- Field locales (Contentful, Strapi i18n with localized fields) become `{ "en": …, "de": … }` values of `localized: true` fields. Keep the source's fallback rules as Separe locale fallbacks (an admin sets them in **Settings › Languages & URLs**).
- One entry per locale becomes one document per language with `_lang` and `_translationOf` (the source-language document's id).
- Do not copy fallback values into a language as if they were translations.

## Spreadsheets and CSV

- Taxonomies and code lists: the taxonomy CSV import ([Taxonomies: import and export](../../../docs/guides/taxonomies.md#import-and-export-csv--json)).
- Redirects: the redirect CSV import ([verification-and-cutover](verification-and-cutover.md#redirects)).
- Other flat records (products, locations, contacts, team members): the CSV import. There is no CSV command: send the file to the route with `separe api` (the Studio's **⋯ › Import CSV…** on a type does the same):

  ```bash
  jq -n --rawfile csv products.csv '{ type: "product", csv: $csv, matchBy: "sku", dryRun: true }' \
    | npx separe api POST '/p/{project}/v1/data/upsert/migration' --data -
  ```

  The route is `POST /p/<project>/v1/data/upsert/<dataset>` with `{ type, csv, dryRun: true }` first (up to 1,000 rows per call; `content:write`). Columns map to fields by name or title (`mapping` overrides, `title.de` is one language), cells convert by field type, `references: { "company": "domain" }` finds referenced documents by a unique field, and `matchBy` (a field with `validation: { unique: true }`, or a slug) updates the document that already has the value instead of creating a duplicate, so reruns converge. The dry run lists every row's errors; a real import is one transaction and writes nothing on an error unless `skipErrors: true`. Drafts by default; `publish: true` only when the user asked ([CSV import and export](../../../docs/guides/csv.md), [HTTP: Upsert and CSV import](../../../docs/reference/http-api/documents.md#upsert-and-csv-import)).
- The same matching without a file: `POST /p/<project>/v1/data/upsert/<dataset>` with `{ type, matchBy, documents, dryRun: true }`, from a script that has already transformed the rows, or from a file with `npx separe api POST '/p/{project}/v1/data/upsert/migration' --data @rows.json`.
- Over MCP, the server skill `separe-content-ops` runs both imports with its upsert tool (`csv` or `documents`).
- Rows that need real transformation (rich text, assets, several types at once) still go through a script ([import-scripts](import-scripts.md)); numbers and booleans sent as strings are normalized on write (`"42"` to `42`, `"yes"` to `true`), and a list item's title is accepted for its value.

## Ask before you start

- Which environment or space, which locales, which statuses (drafts, archived, scheduled)?
- Are assets reachable without authentication? Some CMS CDNs need signed URLs.
- Is there a content freeze, or must a delta run pick up late changes?
