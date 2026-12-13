# General migration workflow

Shared principles for every source. Read this first, then the reference for the source system.

Guide: [Migrating to Separe](../../../docs/guides/migrating/README.md).

## The workflow

| Step | Output | Tooling |
|---|---|---|
| 1. Inventory | source types, counts, languages, statuses, assets, relations | the source's API or export, a small counting script |
| 2. Model | `defineType` code in `separe.config.ts`, deployed | `npx -p @separecms/server separe-server migration import-acf` (WordPress), hand-written types, `npx separe schema diff` / `deploy` |
| 3. Extract | a raw snapshot on disk (`migration/raw/…`) | source API or database, source files, `sanity datasets export` |
| 4. Transform | Separe documents as NDJSON or JSON (`migration/out/…`) | a script in the repository |
| 5. Import | documents and assets in the target dataset | `client.transaction()`, the mutate API, `npx separe-server dataset import` |
| 6. Fix up | bulk corrections after import | `defineMigration` with `npx separe-server migration run` |
| 7. Verify | counts, samples, validation issues, dangling references | `npx separe documents query`, the issues route |
| 8. Cut over | redirects, delta import, DNS, freeze lifted | redirect import route, a rerun of steps 3-5 |

## Inventory

Produce a table before writing transforms:

| Source type | Count | Separe type | Kind | Notes |
|---|---|---|---|---|
| `post` (published) | 1,240 | `post` | document, document-level i18n | 3 languages via WPML |
| `post` (draft) | 31 | `post` | drafts (`drafts.<id>`) | in scope? |
| `category` | 18 | `category` | taxonomy (hierarchical) | CSV import |
| `author` (users) | 9 | `person` | document | users become content, not logins |
| attachments | 3,400 | assets | images and files | 2.1 GB |

Ask the user which statuses, languages and versions are in scope. Users of the old CMS are not migrated as Separe logins: authors become content documents; people who edit get invited in the Studio.

## Mapping

Write the source-to-Separe mapping down (a Markdown table in the repository is enough): every source field, its Separe field and type, the conversion, and what is dropped and why. Report anything without an equivalent instead of silently dropping it.

## Ids

- Derive ids from the source: `post-<sourceId>`, `<type>-<slug>`, or the source id when it is valid. Allowed: letters, digits, `_` and `-`, at most 128 characters, optional `drafts.` prefix; no other dots (`invalid_id` otherwise).
- Published documents have plain ids; drafts are `drafts.<id>`. Writing a plain id publishes content and needs `content:publish`; writing `drafts.<id>` needs `content:write`.
- Singletons have the type name as id (`siteSettings`).
- References use the target's plain id; `"author": "person-12"` is normalized to a reference on write.

## Write order and references

1. Taxonomy terms and other leaf entities (categories, tags, people, locations).
2. Assets (upload, collect the asset ids).
3. Documents that reference them (posts, pages).
4. Documents that reference those (landing pages, navigation in settings).

Inside one transaction the order does not matter: a post and its new author can be created together. Across transactions, a published document whose strong reference points at a missing or unpublished document fails validation. For cyclic references, create both sides in one transaction, or make one side `weak: true` in the schema.

## Rich text

| Source | Do |
|---|---|
| Markdown | send the Markdown string; the server converts headings, quotes, bullet and numbered lists, `**bold**`, `*italic*`, inline code, strike-through and links |
| Markdown with images, code blocks, tables, HTML or MDX components | split them out and write explicit blocks next to the converted text: image members, the built-in `code`, `table` and `gallery` blocks, custom objects for the rest ([markdown](markdown.md)) |
| HTML (WordPress, Drupal, Webflow) | convert to Portable Text in the script (HTML to Markdown, then Markdown; or a Portable Text HTML deserializer), with explicit handling of images, embeds and shortcodes ([wordpress](wordpress.md)) |
| Already Portable Text (Sanity) | keep it as it is |

Never store HTML in a `text` field as the canonical body: it cannot be edited, translated per block or rendered safely.

## Assets

- Upload with `client.assets.upload('image', bytes, { filename, altText })`, or let the server download: `POST /p/<project>/v1/assets/import/<dataset>` with `{ url, filename?, altText?, kind? }` (needs `assets:write`).
- Asset ids are content hashes: identical bytes give the same asset, so reruns do not duplicate files.
- Put the returned asset id into image fields: `"mainImage": { "asset": "image-…" }` (or the plain id string) is normalized on write.
- Carry alt text over; where the source has none, leave the alt field empty and report the count rather than inventing text.

## Languages

Decide the localization model per type first (client skill `separe-content-modeling`, its `localization-models` reference):

- Field-level: one document with `{ "en": …, "de": … }` values; a plain string is stored under the default locale.
- Document-level: one document per language with `_lang`, and `_translationOf` set to the source document's plain id on every translation.

## Rerunnable by design

- `createOrReplace` for documents the migration owns completely, `createIfNotExists` for documents editors may have changed since the first run.
- One `transactionId` per batch makes a retried batch idempotent (`409 transaction_exists` when it already ran).
- Log every skipped or failed source item with the reason, and finish with a summary (read, written, skipped, failed).
