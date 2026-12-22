---
updated: 2026-12-21
---

# Migrating to Separe

Move a website's content into Separe from another CMS, a static site generator, Notion or a spreadsheet. This page is the plan every migration follows. The source pages add what is specific to each system.

Every way in ends in the same write pipeline. Validation, history, references and webhooks work as for any edit in the Studio.

**On this page**

- [The plan](#the-plan)
- [Prepare](#prepare)
- [Three ways to migrate](#three-ways-to-migrate)
  - [With an agent](#with-an-agent)
  - [With the CLI](#with-the-cli)
  - [With your own script](#with-your-own-script)
- [Verify](#verify)
- [Cut over](#cut-over)

**From a source**

- [WordPress](wordpress.md): ACF field groups to schema code, posts from the WP REST API, dates, terms and redirects.
- [Sanity](sanity.md): port the schema code, then import a `sanity datasets export` archive as it is.
- [Notion](notion.md): wikis to page trees, databases to Notion-style types, properties, relations and links between pages.
- [Markdown and static site generators](markdown.md): Hugo, Jekyll, Astro, Eleventy and Next.js MDX. Front matter to fields, the body to Portable Text.
- [Other CMSes and spreadsheets](other-sources.md): Contentful, Strapi, Webflow, Drupal, Ghost, and CSV or JSON files.

## The plan

1. **Prepare:** take an inventory, map it to a schema, decide the URLs, set up a staging dataset.
2. **Model:** deploy the schema before you import anything.
3. **Extract:** save the source to disk, and transform from that copy.
4. **Import** into the staging dataset, with a dry run first.
5. **Verify:** counts, references, images, SEO fields and redirects.
6. **Cut over:** freeze, run a last delta import, switch the website.

Keep every step repeatable. A rerun should give the same result, not duplicates.

## Prepare

### Take an inventory

Count what the old site holds before you write any mapping:

- **Content types:** each type, with its count per status (published, draft, scheduled, archived).
- **Fields:** each type's fields, and which ones are rich text, references, lists or media.
- **Media:** the number of files, their total size, where they are hosted, and whether they have alt text.
- **URLs:** the permalink pattern of each type. Keep a list of every live URL, from the sitemap or a crawl.
- **Users and authors:** who writes, and who only appears as a byline.
- **Languages:** which ones, and whether translations are one entry per language or one entry with all languages.

A short table in the repository is enough:

```text
post        1,240 published, 31 drafts   3 languages      → post
category    18                           hierarchical     → category (taxonomy)
author      9                                             → person
media       3,400 files, 2.1 GB          alt text on 60 % → assets
```

Users of the old system do not become Separe logins. Authors become documents, such as a `person` type, or [profiles](../profiles.md). People who edit are invited in the Studio.

### Map types and fields to a schema

- **A content type** becomes a document type.
- **A settings page** (site options, footer) becomes a singleton: one document, its id is the type name.
- **Categories and tags** become a [taxonomy](../taxonomies.md).
- **Repeating parts** (a repeater, flexible content, modular blocks) become an array of objects, often a [page builder](../page-builder.md).
- **Rich text** becomes Portable Text. Markdown is converted on write.
- **Links between entries** become references.
- **Translations** become localized fields, or one document per language ([Localization](../localization.md)).

Write the mapping down: every source field, its Separe field, the conversion, and what you drop and why. Model what the content is, not how the old templates showed it ([Content modeling](../content-modeling.md)).

Deploy the schema before the first import. An import is validated against the deployed schema:

```bash
npx separe schema diff
npx separe schema deploy
```

**Ids.** Derive every document id from the source, such as `post-123` or `category-news`. A rerun then updates the same documents instead of creating new ones.

- Ids are letters, digits, `_` and `-`, at most 128 characters. No dots, except the `drafts.` prefix.
- Published documents have plain ids. Drafts are `drafts.<id>`.

### Decide URLs and redirects

1. Choose the URL pattern of each type, such as `/blog/:slug` ([URLs and routing](../urls-and-routing.md#3-permalinks)).
2. Keep the old URL on every document, in a hidden field:

   ```ts
   defineField({ name: 'legacyUrl', type: 'string', hidden: true })
   ```

3. List the old URLs that change. They become [managed redirects](../urls-and-routing.md#redirect-manager) at cutover. A regular expression covers a whole pattern, such as `^/\d{4}/\d{2}/(?<slug>[^/]+)/?$` to `/blog/$<slug>`.

Keeping the same URLs is the simplest choice. Then only the URLs that change need a redirect.

What a slug can hold:

- Letters of any script, digits, `-`, `_` and `/`: `hello-world`, `čerešňa`, `добрый-день` ([slug field](../../reference/schema/field-types.md#slug)).
- A slug outside ASCII is percent-encoded in the URL, as browsers send it. Old sites often store such slugs encoded (`%d0%b4%d0%be…`): decode them before you write them, so the slug is the readable text.
- Spaces and punctuation are refused. An old URL that no slug can express keeps working as a redirect from the old path to the new one.

Old URLs with a query, such as WordPress's `/?p=123`, become redirects whose `from` has that query. Such a rule matches only that query, never the bare path ([Redirect manager](../urls-and-routing.md#redirect-manager)).

### Media

- Upload every file into Separe. Production content must not depend on the old CDN.
- Asset ids come from the file's content. The same file uploaded twice is one asset, so reruns do not duplicate files.
- Keep a map from old URL to asset id on disk.
- Carry the alt text over. Where the source has none, leave it empty and count the gaps. Do not invent alt text.

Three ways to upload, all with `assets:write`:

- **Agents:** `upload_asset` with a public `url`, or the bytes.
- **Scripts:** `client.assets.upload` from the SDK.
- **HTTP:** the server downloads a public URL for you.

  ```bash
  curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/assets/import/migration" \
    -H "Authorization: Bearer $SEPARE_TOKEN" \
    -H 'Content-Type: application/json' \
    -d '{
      "url": "https://old.example.com/uploads/team.jpg",
      "altText": "The team in the office"
    }'
  ```

### A staging dataset

Run the first full imports in a dataset you can throw away, not in `production`.

1. Create it in **Settings › Data › Datasets**. Or over HTTP, as an admin:

   ```bash
   npx separe api POST datasets --data '{ "name": "migration", "visibility": "private" }'
   ```

2. Import, check, fix the transform, and import again until it is clean.
3. Move the result to `production`: run the same import against `production`, or promote the dataset.

   ```bash
   npx separe-server dataset promote --from migration --to production --dry-run \
     --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_ADMIN_TOKEN"
   ```

What promote does ([Promote a dataset](../../self-hosting/backups-and-migration.md#7-promote-a-dataset-staging--production)):

- It copies published documents by default. The dry run's `draftsLeft` counts the drafts that stay behind; `--mode all` takes them too.
- It carries the managed redirects you set up in the staging dataset. They merge with the target's own redirects; where both have the same `from`, the staging one wins, and the dry run lists it under `redirects.conflicts`.
- It takes a safety snapshot of the target first. The snapshot holds documents, not redirects.

### Freeze the old site and the dataset

**The old site.** Agree a date from which nobody edits there. If editors must keep working, plan a delta run instead: at cutover, import only what changed since the first run.

**The Separe dataset.** A frozen dataset is read-only for everyone. Use it while you check an import, or as the content freeze before launch.

- In the Studio: **Settings › Data › Datasets ›** the dataset **› Freeze…**.
- Agents:

  ```text
  update_dataset {
    "frozen": true,
    "note": "Checking the WordPress import",
    "dataset": "migration"
  }
  ```

What to know:

- A frozen dataset refuses imports too (`409 dataset_frozen`). Unfreeze it before a delta run.
- A dataset import does not freeze anything. It writes each dataset in one transaction.
- Promote, restore and migrations run on the server freeze the datasets they rewrite while they run ([Datasets: freeze a dataset](../datasets.md#freeze-a-dataset)).

## Three ways to migrate

Pick by who does the work. You can mix them: an agent can write the script, and the CLI can run it.

### With an agent

Claude Code, Codex, Cursor or any MCP client can run the whole migration: read the source, propose the schema, write and run the import, upload media, set redirects and check the result.

1. **Connect it to Separe** over MCP ([Connect an agent](../../getting-started/connect-an-agent.md)):

   ```bash
   npx separe agents mcp --url https://cms.example.com
   ```

   On the consent screen, choose the project and what the agent may do.

2. **Install the client skills** in the website's repository. The skill `separe-migration` holds the procedure.

   ```bash
   npx separe agents skills
   ```

   With Claude Code, Cursor or Codex you can install the plugin instead:

   ```text
   /plugin marketplace add separecms/separe-skills
   /plugin install separe@separe-skills
   ```

   The server skills (`separe-content-ops`, `separe-media`, `separe-admin`) come over MCP. There is nothing to install.

3. **Give it the source:** access to the old site's API or database, and files such as an ACF field group export or a folder of Markdown in the repository.
4. **Ask.** For example:

   ```text
   Migrate the blog at https://old.example.com (WordPress) into the Separe project in separe.config.ts.
   The ACF export is in migration/raw/acf-export.json. The WP REST API is public.

   1. Inventory: count posts, pages, categories, tags, authors and media, and list the languages.
   2. Propose the schema from the ACF export. Show me the mapping before you deploy anything.
   3. Write the import as scripts in migration/. Read from a snapshot on disk, use ids like post-<wp id>,
      keep each post's old URL in legacyUrl, and upload every image into Separe.
   4. Import into the migration dataset: a dry run first, then for real. Drafts only, do not publish.
   5. Build redirects from legacyUrl and import them with a dry run.
   6. Report counts per type (source and Separe), validation issues, images without alt text,
      and what you could not migrate.

   Ask me before you deploy the schema, publish, or write to production.
   ```

What the agent does, and the tools it uses:

- **Reads the source** with its own tools (files, `curl`) and writes the inventory and mapping for you to approve.
- **Proposes the schema.**
  - In the website's repository, it writes `defineType` code in `separe.config.ts`, then runs the schema diff and deploy shown [above](#map-types-and-fields-to-a-schema).
  - On a project whose schema is edited live, it writes the type from the field types and the guide, then saves it with a dry run first:

    ```text
    get_schema { "format": "guide" }
    upsert_type { "definition": { … }, "dryRun": true }
    ```

  - Or you build the types yourself in the Studio, with **Schema › Add document type** ([Studio](../studio.md#add-a-document-type)).
- **Imports the content.** For more than a few hundred documents it writes a script ([With your own script](#with-your-own-script)). For less, it calls the tools directly:

  ```text
  mutate {
    "mutations": [
      { "createOrReplace": { "_id": "drafts.post-123", "_type": "post", "title": "Hello" } }
    ],
    "dryRun": true,
    "dataset": "migration"
  }

  upsert_documents {
    "type": "product", "csv": "<the CSV text>", "matchBy": "sku",
    "dryRun": true, "dataset": "migration"
  }

  import_archive {
    "url": "https://files.example.com/production.tar.gz",
    "dataset": "migration", "as": "archive"
  }
  ```

- **Uploads media:**

  ```text
  upload_asset {
    "url": "https://old.example.com/uploads/team.jpg",
    "altText": "The team in the office",
    "dataset": "migration"
  }
  ```

- **Sets redirects:**

  ```text
  update_redirects {
    "import": { "csv": "<the CSV text>", "mode": "merge" },
    "dryRun": true,
    "dataset": "migration"
  }
  ```

- **Verifies** with `query`, `validate_documents`, `list_assets` and `resolve_route` ([Verify](#verify)).

The core toolset lists the [core tools](../../reference/mcp-tools/core-tools.md#core-tools). `mutate`, `upsert_documents`, `update_redirects`, `import_archive` and `update_dataset` are in the `content`, `data` and `admin` toolsets. An agent can call them by name anyway, or list them with `?toolsets=core,content,data,admin` on the MCP URL ([Toolsets](../../reference/mcp-tools.md#toolsets)).

**Permissions and approvals.**

- The consent screen chooses **Drafts, reviewed by a person**: read content and the schema, write drafts, upload assets. That is enough to import drafts and media.
- Drafts an agent writes wait in **All tasks › Agent drafts**. A person reviews them there, and publishes them one by one, or in bulk from the document list.
- To publish, write published ids, or set redirects, the agent needs the publish permission. Choose **Drafts and publishing** on the consent screen.
- To deploy or edit the schema, it needs the schema permission. In a repository, the CLI deploys with your login.
- Admin is needed for a whole-archive import (`import_archive`), freezing and promoting datasets, snapshots, and keeping original creation dates (`keepCreatedAt`).
- An **agent policy** makes chosen tools wait for a person ([Agent policies](../ai-agents.md#agent-policies)). This one holds every publishing call in **All tasks › Requests**:

  ```json
  { "requireApproval": ["content.publish"] }
  ```

- Dry runs never wait for approval, because they save nothing.

### With the CLI

There are two CLIs ([The command line](../cli.md)):

- **`separe`**, from the `separe` package, runs in the website's repository against a server.
- **`separe-server`**, from `@separecms/server`, has the server commands: archive imports, the ACF converter, migrations and promote. It runs where the server is installed, or against a server with `--url`, `--project` and an admin `--token`.

Sign in once:

```bash
npx separe login --url https://cms.example.com
```

**Convert ACF field groups** to schema code. No server is needed:

```bash
npx -p @separecms/server separe-server migration import-acf acf-export.json --out schema.ts
```

**Import an archive:** a Separe export, a Sanity export, or NDJSON (one document per line).

```bash
npx separe-server dataset import export.tar.gz --dataset migration --dry-run \
  --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_ADMIN_TOKEN"
npx separe-server dataset import export.tar.gz --dataset migration \
  --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_ADMIN_TOKEN"
```

**Import a CSV file** into one type. There is no CSV command: send the file to the CSV route with `separe api`. The dry run lists every row's errors.

```bash
jq -n --rawfile csv products.csv '{ type: "product", csv: $csv, matchBy: "sku", dryRun: true }' \
  | npx separe api POST '/p/{project}/v1/data/upsert/migration' --data -
```

**Import taxonomy terms** from a CSV (`code;slug;title;parent`):

```bash
jq -n --rawfile csv categories.csv '{ csv: $csv, dryRun: true }' \
  | npx separe api POST '/p/{project}/v1/taxonomies/migration/category/import' --data -
```

- Rows match existing terms by `code`, then `slug`. A row with only a `title` matches the term whose slug the title gives, so a rerun updates instead of duplicating.
- A real run with a bad row writes nothing and answers `422 terms_import_failed` with the report. Fix the rows, or send `skipErrors: true` to import the others.

**Anything else** is a route you call with `separe api`. For example, mutations from a file:

```bash
npx separe api POST '/p/{project}/v1/data/mutate/migration?dryRun=true' \
  --data @migration/out/batch-1.json
```

**Fix content after an import** with a `defineMigration` module ([Migrations as code](../../self-hosting/backups-and-migration.md#9-migrations-as-code)):

```bash
npx separe-server migration run migration/fill-excerpt.js --dataset migration --dry-run \
  --url https://cms.example.com --project a1b2c3d4 --token "$SEPARE_ADMIN_TOKEN"
```

The Studio does some of this without a terminal:

- **Settings › Data › Export / Import** imports Separe and Sanity archives and NDJSON, with a preview.
- A type's list menu, **⋯ › Import CSV…**, imports rows ([CSV import and export](../csv.md)).
- **Settings › Languages & URLs › Redirects** imports a redirect CSV.

### With your own script

A script gives full control over the transform: HTML to Portable Text, assets, references and several types at once. It runs from the website's repository with the `separe` package.

1. Install the package:

   ```bash
   npm install separe
   ```

2. Create a token for the script in **Settings › API › Tokens › New token**. The **editor** role writes, publishes and uploads. Keep it in `.env.local`, never in code. On the server, the CLI creates one too ([`tokens create`](../../reference/cli/server.md#tokens)):

   ```bash
   npx separe-server tokens create --project a1b2c3d4 --label "Migration" --role editor --datasets migration
   ```

3. Write the script. This one imports posts in batches:

   ```ts
   // migration/import-posts.ts
   import { readFileSync } from 'node:fs'
   import { createClient } from 'separe'

   const client = createClient({
     apiHost: process.env.SEPARE_URL!,
     projectId: process.env.SEPARE_PROJECT_ID!,
     dataset: process.env.SEPARE_DATASET ?? 'migration',
     token: process.env.SEPARE_MIGRATION_TOKEN!,
   })

   const docs = readFileSync('migration/out/posts.ndjson', 'utf8')
     .trim()
     .split('\n')
     .map((line) => JSON.parse(line))
   const BATCH = 200

   for (let i = 0; i < docs.length; i += BATCH) {
     const tx = client.transaction()
     for (const doc of docs.slice(i, i + BATCH)) tx.createOrReplace(doc)
     const res = await tx.commit({
       transactionId: `import-posts-${i / BATCH}`,
       dryRun: process.env.DRY_RUN === '1',
     })
     const invalid = res.validation.filter((v) => !v.valid)
     console.log(`batch ${i / BATCH}: ${res.results.length} written, ${invalid.length} invalid`)
   }
   ```

4. Run it with a dry run, then for real:

   ```bash
   DRY_RUN=1 node --env-file=.env.local migration/import-posts.ts
   node --env-file=.env.local migration/import-posts.ts
   ```

The rules that keep a script safe to rerun:

- **Batches.** At most 1,000 mutations per request. Batches of 100 to 500 are easier to fix. One transaction is all or nothing.
- **Idempotent ids.** Ids from the source, written with `createOrReplace` (the migration owns the document) or `createIfNotExists` (editors may have changed it since).
- **`transactionId`.** A retried batch with the same id is refused with `409 transaction_exists`, so it never runs twice. Change the id when you rerun after fixing the transform.
- **Dry runs.** `dryRun: true` validates everything and saves nothing. It checks references against what is already in the dataset, so a dry run of posts reports their terms and authors as missing until those are imported for real. Dry-run each step, then run it, then dry-run the next one.
- **Order.** References and media first: taxonomy terms and people, then assets, then posts, then pages and navigation that point at posts. Inside one transaction the order does not matter.
- **Warnings.** A Markdown body comes back with `markdown_flattened` warnings for what stayed text, such as an image or a table in a field without that block ([Markdown: what the server converts](markdown.md#what-the-server-converts)). A date-time without a time zone comes back with `datetime_without_zone`. Collect them in the script's summary.
- **Loose values.** Writes accept plain ids for references, a slug string, an asset id for an image, Markdown for Portable Text and `"yes"` for a boolean ([Input normalization](../../reference/mutations-and-actions.md#input-normalization)).

A document as a script sends it:

```ts
const doc = {
  _id: `post-${src.id}`,
  _type: 'post',
  title: src.title,
  slug: src.slug,                          // stored as { _type: 'slug', current }
  publishedAt: src.date,                   // an ISO date-time with Z or an offset, stored in UTC
  author: `person-${src.authorId}`,        // a reference
  categories: src.categorySlugs,           // taxonomy terms by id, code or slug
  mainImage: assetIds.get(src.imageUrl),   // an asset id becomes an image value
  body: src.markdown,                      // Markdown becomes Portable Text
  legacyUrl: src.url,
}
```

A date-time without a time zone, such as WordPress's `2024-05-03 09:00:00`, is read in the server's time zone. Send UTC with `Z` (WordPress's `date_gmt` plus `Z`) or with an offset, so the date does not depend on where the server runs. The write returns a `datetime_without_zone` warning for each such value, in dry runs too ([Validation codes](../../reference/validation-codes.md#warning-codes)).

Without Node, send the same mutations over HTTP from any language ([Mutations and actions](../../reference/mutations-and-actions.md)):

```bash
curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/data/mutate/migration?dryRun=true" \
  -H "Authorization: Bearer $SEPARE_MIGRATION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "transactionId": "import-posts-0",
    "mutations": [
      { "createOrReplace": { "_id": "post-123", "_type": "post", "title": "Hello" } }
    ]
  }'
```

Flat rows need no script: the [CSV import](../csv.md) maps columns to fields and updates rows that exist by a unique field.

## Verify

Check the staging dataset first, then `production` after the last run. A migration is done when the numbers match, samples look right, references resolve and old URLs redirect.

**Counts per type.** Compare them with the inventory:

```bash
npx separe documents query 'count(*[_type == "post"])' --dataset migration
npx separe documents query 'count(*[_type == "post" && string::startsWith(_id, "drafts.")])' \
  --dataset migration --perspective raw
npx separe documents query 'count(*[_type == "separe.imageAsset"])' \
  --dataset migration --perspective raw
```

**Validation.** The server checks the whole dataset again after an import. List what fails:

```bash
npx separe api GET '/p/{project}/v1/data/issues/migration'
```

Agents call `validate_documents` without arguments. Fix the transform and rerun, rather than editing hundreds of documents by hand.

**Broken references and links.** References that point nowhere:

```groq
*[_type == "post" && defined(author) && !defined(author->_id)]{ _id, "ref": author._ref }
```

Search the bodies for links to the old domain. Links live in each block's `markDefs`, not in its text:

```bash
npx separe documents query \
  '*[_type == "post" && count(body[].markDefs[href match "*old.example.com*"]) > 0]{ _id, title }' \
  --dataset migration --perspective raw
```

**Images.** List images without alt text, and files nothing uses. Agents:

```text
list_assets { "alt": "missing", "dataset": "migration" }
list_assets { "usage": "unused", "dataset": "migration" }
```

From a terminal, the same filters on the asset list:

```bash
npx separe api GET '/p/{project}/v1/assets/migration?alt=missing'
npx separe api GET '/p/{project}/v1/assets/migration?usage=unused'
```

An image counts as described when the field has its own `alt` or the asset has `altText`.

**Samples.** Open about ten documents of each type in the Studio: the longest, the oldest, one per language, one with every optional field. Compare them with the old page: headings, lists, links, images, embeds and special characters.

**SEO metadata.** Check that meta titles, descriptions and share images came over into the [`seo` field](../seo.md#the-seo-field). In the Studio, **SEO › Audit** scores every page, worst first ([The SEO page](../seo.md#the-seo-page)).

**Redirects.** Import them with a dry run first ([Redirect manager](../urls-and-routing.md#redirect-manager)):

```bash
jq -n --rawfile csv migration/out/redirects.csv '{ csv: $csv, mode: "merge", dryRun: true }' \
  | npx separe api POST redirects/migration/import --data -
```

- The answer lists `created`, `updated`, `unchanged`, `errors` and `warnings`. It is all or nothing.
- Loops fail with `redirect_loop`. Point chains at the final URL.
- `mode: "replace"` deletes manual redirects that are not in the file. Use it only on purpose.

**Every old URL.** Resolve each URL from the inventory's list against the new routes. Each one must answer `200` (it still exists) or a redirect (`301`, `302`, `307` or `308`) to a page that exists. A `404` is a page you lost.

```bash
while read -r url; do
  path=$(printf '/%s' "${url#*://*/}" | jq -sRr @uri)
  status=$(npx separe api GET "/p/{project}/v1/routes/migration/resolve?path=$path" \
    | jq -r '"\(.status) \(.redirect // .path // "")"')
  echo "$status $url"
done < migration/raw/legacy-urls.txt | grep -Ev '^(200|30[1278]) '
```

The loop prints only the URLs that fail. Agents call `resolve_route` with each `path`.

**The sitemap.** Fetch it and compare it with the old site's list of URLs ([SEO: sitemap](../seo/sitemaps.md#sitemap)):

```bash
curl -s "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/routes/production/sitemap.xml"
```

## Cut over

1. **Freeze the old site**, or plan the delta run.
2. **Run the last import** against `production`, or promote the staging dataset. For a delta run, extract what changed since the first run and import it again. Scripts use `createOrReplace`; archive imports skip the ids that are already there (`--conflict skip`, the default).
3. **Check the counts** again.
4. **Take a snapshot** of the state at cutover, so it can be restored: **Settings › Data › Backups**, or:

   ```text
   create_snapshot { "label": "Before the switch from WordPress" }
   ```

5. **Freeze the dataset** if nobody should edit during the switch. Unfreeze it once the site runs.
6. **Switch the website** to read from Separe, with webhooks for revalidation ([Connect any frontend](../frontend-integration.md)). The website must apply the managed redirects: the Next.js proxy does it, other stacks read them from the routes API ([URLs and routing](../urls-and-routing.md#9-nextjs)).
7. **Switch DNS** or deploy the new build. Then open the home page, a sample of each type, search, forms, the sitemap and a list of old URLs.
8. **Keep the old export** and the files in `migration/raw/`. Keep the old system read-only for a while.
9. **Hand over:** invite the editors and tell them what changed.

Report to whoever owns the site:

- counts per type: in the source, imported, skipped, failed, and why;
- validation issues left, and the plan to fix them;
- what was not migrated (comments, user accounts, revision history, custom components) and why;
- the number of redirects and the URLs you checked.

## See also

- [Add Separe to an existing website](../../getting-started/existing-website.md): move one section at a time.
- [Backups and migration](../../self-hosting/backups-and-migration.md): archives, snapshots, promote and migrations as code.
- [Mutations and actions](../../reference/mutations-and-actions.md): the write API.
- [CSV import and export](../csv.md): rows into a type, updates by a unique field.
