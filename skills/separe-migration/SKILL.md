---
name: separe-migration
description: Plan and run a content migration into Separe CMS from WordPress (ACF field groups with separe-server migration import-acf, posts over the WP REST API), from Sanity (dataset export archives imported as they are), from Markdown or MDX files with frontmatter, from Notion (a Markdown and CSV export, or the Notion API), and from other CMSes (Contentful, Strapi, Webflow, Drupal, HTML, CSV) - inventory, schema mapping, deterministic ids, assets, Portable Text, references, taxonomies, redirects, validation and cutover. Use when the user wants to move, import or replatform content into Separe, convert an ACF export, import a Sanity dataset or tar.gz, import Markdown files, write an import script with createClient and transactions or defineMigration, or plan redirects and cutover.
license: MIT
compatibility: For a website repository that depends on the separe npm package (Node 24 or newer). Needs no MCP connection; imports go over HTTP with a token the user provides, and some steps run where @separecms/server is installed.
metadata:
  audience: client
  separe-version: ">=0.91.0"
---

# Separe migration

> **Audience:** client skill, for a coding agent in a website or plugin repository; no MCP connection needed. **Targets:** `separe >=0.91.0`. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

Move content from another system into Separe with repeatable scripts, not one-off edits. Treat a migration as a content strategy and ETL project: model first, extract to disk, transform deterministically, import in order, validate, then cut over with redirects. The site depends on the `separe` package: `npm install separe` gives the SDK (`createClient`, `separe/migrate`) and the `separe` CLI (`schema deploy`, `documents query`). Before it is on npm, install the tarball that `node scripts/pack.mjs` builds in a Separe checkout ([Ecosystem: npm packages](../../docs/getting-started/ecosystem.md#npm-packages)).

Four operations are server commands of `@separecms/server` (`npx separe-server …`, run where the server is installed or against it with `--url`, `--project` and an admin `--token`): `migration import-acf` (no server needed: `npx -p @separecms/server separe-server migration import-acf`), `dataset import`, `migration run` and `migration rename-field`. The last three also have an HTTP route, given in the references. Flat records from a spreadsheet need no script: the CSV import route maps columns to fields and updates by a unique field. There is no CSV command; send the file with `separe api` ([other-sources](references/other-sources.md#spreadsheets-and-csv)). Any other route is a `separe api` call too.

This skill needs no MCP connection. When the agent is also connected to Separe over MCP, the server skills `separe-content-ops` (CSV import and upserts, views, bulk publish) and `separe-admin` (datasets, the freeze, archive imports, snapshots) name the tools for the same steps.

## When to Apply

- Replatforming a site from WordPress, Sanity, Contentful, Strapi, Webflow, Drupal, a static site generator or plain HTML.
- Importing Markdown or MDX files with frontmatter (Astro content collections, Hugo, Jekyll, Eleventy, Docusaurus).
- Moving a Notion workspace: a wiki of nested pages, or databases with properties and relations.
- Converting an ACF field-group export into Separe schema code.
- Importing a Sanity `dataset export` archive, or NDJSON.
- Writing or reviewing an import script, a `defineMigration` module or a redirect import.
- Planning the cutover: content freeze, delta import, redirects, checks.

## Global Rules

1. **Schema first.** Model the content in `separe.config.ts`, run `npx separe schema diff` and deploy it before importing anything; an import validates against the deployed schema. Use the client skill `separe-content-modeling` to design it: model what the content is, not how the old site rendered it.
2. **Deterministic ids.** Derive every document id from the source (`wp-post-123`, `post-<slug>`, the Sanity id). Ids are letters, digits, `_` and `-` (max 128, optional `drafts.` prefix; no other dots). Reruns then converge with `createOrReplace` or `createIfNotExists` instead of creating duplicates.
3. **Snapshot the source to disk** before transforming, and transform from that snapshot, so a rerun never depends on the old system being up.
4. **Import referenced documents before the documents that reference them**, or in the same transaction: a published document may only strongly reference published documents.
5. **Rich text becomes Portable Text**, never a raw HTML string. Separe converts Markdown strings on write (headings, quotes, lists, bold, italic, inline code, strike, links); everything else needs explicit blocks: image members, the built-in `code`, `table`, `gallery`, `embed` and `video` blocks (add them to the field's `of`), and custom objects only for what has no built-in block.
6. **Upload assets into Separe.** Production content must not depend on the old CDN. Asset ids are content hashes, so uploading the same file twice returns the same asset; keep a map from old URL to asset id on disk for traceability.
7. **Try every write first.** `dryRun` on HTTP writes, `--dry-run` on CLI imports and migrations, and a scratch dataset for the first full run. A frozen dataset refuses every write, imports included (`409 dataset_frozen`): check it is writable before an import, and freeze it yourself only to check a finished import or for the cutover ([verification-and-cutover](references/verification-and-cutover.md#the-dataset-freeze)).
8. **Never paste tokens into code or chat.** A write token (Editor role: writes, publishes and uploads) lives in an environment variable; dataset imports and migrations need an admin token. A person creates them in the Studio (**Settings › API › Tokens**).
9. **Keep the old URLs.** Store the legacy path or id on each document, and import redirects from it before cutover.
10. **A migration is done only after counts, samples, references and redirects are checked** (the `verification-and-cutover` reference).

## Quick Reference

Plan and build

- [general](references/general.md) - the workflow, inventory, mapping table, ids, write order, assets, rich text
- [import-scripts](references/import-scripts.md) - script patterns with `createClient`, transactions, asset uploads, batching, reruns, `defineMigration`
- [verification-and-cutover](references/verification-and-cutover.md) - validation, counts, dangling references, redirects, content freeze, delta runs

Sources

- [wordpress](references/wordpress.md) - `separe-server migration import-acf`, WP REST API export, HTML to Portable Text, terms, media, redirects
- [sanity](references/sanity.md) - schema code mapping, `dataset import` of a Sanity archive, what is converted and what is not
- [markdown](references/markdown.md) - frontmatter files to documents, what the Markdown converter handles, images and MDX
- [notion](references/notion.md) - a Notion export (the importer, `separe-server dataset import <export.zip>`) or the Notion API: pages to a page tree, databases to Notion-style types, properties, relations, links between pages
- [other-sources](references/other-sources.md) - Contentful, Strapi, Webflow, Drupal, static HTML, and spreadsheets with the CSV import and upserts

## How to Use

1. Read [general](references/general.md), then the reference for the source system.
2. Ask what is unclear before writing code: source access (API, database, files, credentials), the target project and dataset, which content is in scope (drafts, archived posts, languages, versions), whether media moves, and who owns the schema.
3. Produce a short plan for the user: content inventory, source-to-Separe mapping, extraction, transformation, import order, validation and cutover. Get agreement.
4. Build the scripts in the repository (for example `migration/`), run them against a scratch dataset with dry runs, fix, rerun until clean.
5. Run against production, verify ([verification-and-cutover](references/verification-and-cutover.md)), import redirects, cut over.
6. Deeper guides: [Migrating to Separe](../../docs/guides/migrating/README.md) and its source pages ([WordPress](../../docs/guides/migrating/wordpress.md), [Sanity](../../docs/guides/migrating/sanity.md), [Notion](../../docs/guides/migrating/notion.md), [Markdown](../../docs/guides/migrating/markdown.md), [other sources](../../docs/guides/migrating/other-sources.md)), [Backups and migration](../../docs/self-hosting/backups-and-migration.md), [Mutations and actions](../../docs/reference/mutations-and-actions.md).
