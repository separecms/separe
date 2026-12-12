---
updated: 2026-12-12
---

# CLI: content, schema and types

The commands a website or plugin repository runs against a project: media, preview links, search, TypeScript types, documents, any API route, the schema and plugins, routing and firewall snapshots, automations and UI dictionaries.

How to run the CLI, the flags every command shares, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [media](#media)
- [preview-links](#preview-links)
- [embeds](#embeds)
- [search](#search)
- [typegen](#typegen)
- [documents](#documents)
- [api](#api)
- [schema and plugins](#schema-and-plugins)
- [routes](#routes)
- [firewall](#firewall)
- [automations](#automations)
- [i18n](#i18n)

## media

Both commands need `assets:write` on the dataset. `--dataset` defaults to `SEPARE_DATASET`, else `production`. Both take `--config`.

```bash
npx separe media upload hero.jpg team.png --alt "The team at the harbour"
npx separe media upload brochure.pdf --folder "Brand/Print" --json
npx separe media warm --all --dry-run
npx separe media warm --document post-launch --dataset production
npx separe media warm --assets image-…,image-… --wait --json
```

**`media warm`** makes the image sizes websites ask for, in the background on the server. The server already does this on upload and publish; run it after an import or a restore, or before a launch ([Sizes before the first visitor](../../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)). Pass exactly one of:

- **`--document <id>`**: the images of one document (its published version, else the draft).
- **`--assets <id,id,…>`**: image asset ids, up to 1000.
- **`--all`**: the images of every published document in the dataset.

And:

- **`--dry-run`**: count the sizes that would be made; make none.
- **`--wait`**: answer when the sizes are made. Without `--url`, the command always waits.

Over HTTP the same is `POST /p/:projectId/v1/assets/:dataset/warm` ([HTTP API](../http-api/assets.md)). Agents call that route with `call_api`.

**`media upload <file> [<file> …]`** uploads each file to the media library and prints its asset id:

```text
✓ image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-jpg  hero.jpg
✓ image-5c1d9e0a…-800x800-png  team.png (already in the library)
2 of 2 uploaded to production (https://cms.example.com (project 7cr5wa0e))
```

- Images (`.jpg`, `.jpeg`, `.png`, `.webp`, `.avif`, `.gif`, `.svg`) become image assets, other files file assets.
- **`--kind image|file`**: choose instead of the extension.
- **`--alt <text>`**, **`--title <text>`**: the alt text and title of every file in the call.
- **`--folder <path or id>`**: put new files in a [media folder](../../guides/images-and-media/library.md#folders), `"Brand/Print"` or its `fld_…` id. An unknown folder fails before anything is stored.
- **`--json`**: one entry per file, `{ file, id, url, deduplicated, document }`, or `{ file, error: { code, message, hint } }`.

Rules:

- The same bytes uploaded again give the existing asset (`deduplicated`).
- Every file is read before the first upload, so a wrong path uploads nothing.
- A file the server refuses is reported, and the others still go up. The command then exits `1`.
- There is no dry run.

Over HTTP each file is `POST /p/:projectId/v1/assets/images/:dataset` or `…/files/:dataset`.

## preview-links

Links that show a draft, or a whole content release, to someone without an account, on a read-only page of the server ([Preview links](../../guides/preview-links.md)). The `preview_links` module must be on.

```bash
npx separe preview-links create --document editing-in-two-passes --label "Jana, legal" --days 7
npx separe preview-links create --release "$RELEASE_ID" --days 3 --json
npx separe preview-links list --document editing-in-two-passes --status active,expiring
npx separe preview-links extend "$LINK_ID" --days 14
npx separe preview-links revoke "$LINK_ID" --dry-run
npx separe preview-links revoke "$LINK_ID"
```

- **`create --document <id> | --release <id>`**: make a link and print it, its expiry and its id. Without `SEPARE_SECRET_KEY` on the server the link is shown once: copy it then.
- **`list`**: the links you may manage, with their status, what they show, the label, the expiry and the opens. The link itself is printed when the server keeps it and you may copy it.
- **`extend <id>`**: a new expiry, counted from now. An expired link works again, at the same address.
- **`revoke <id> [<id> …]`**: turn links off for good, up to 200, all or none.

Flags:

- **`--label <text>`** (`create`, `extend`): for whom the link is. Only your team sees it.
- **`--days <n>`** or **`--expires-at <ISO time>`** (`create`, `extend`): the expiry, within the project's longest expiry (30 days unless changed). Without either, `create` uses the project's default (7 days).
- **`--document <id>`**, **`--release <id>`** (`list`): the links of one document or release.
- **`--status <list>`** (`list`): `active`, `expiring`, `expired`, `revoked`, `suspended`, separated by commas.
- **`--search <text>`** (`list`): by label, title or maker.
- **`--dataset <name>`** (`create`, `list`): another dataset than `production`.
- **`--dry-run`** (`revoke`): show the links it would revoke, and change nothing.
- **`--json`**: the server's answer: `{ link, url, shownOnce }` for `create`, the list of links for `list`, the link for `extend`, `{ revoked, links }` for `revoke`.

`$LINK_ID` is the `plk_…` id that `create` and `list` print. A release id is in the Studio's **Releases** screen, or `GET /v1/projects/:projectId/releases`.

The token needs `preview:share`: the role editor, developer or admin. Without `--url` the command works on this machine's data directory as the instance admin. Over HTTP the same is `/v1/projects/:projectId/preview-links` ([HTTP API: preview links](../http-api/documents.md#preview-links)).

## embeds

`separe embeds refresh` re-resolves stale [embed](../schema.md) previews (title, thumbnail, player HTML) and saves them where they are stored, one transaction per document. Run it from cron.

```bash
npx separe-server embeds refresh --project 7cr5wa0e --dry-run
npx separe-server embeds refresh --project 7cr5wa0e --dataset production --older-than-days 14 --limit 100
```

| Flag | Default | Meaning |
|---|---|---|
| `--project <id>` | – | Project. |
| `--dataset <name>` | the default dataset | Dataset. |
| `--older-than-days <n>` | `30` | Embeds fetched longer ago are stale; `0` refreshes all. A number of at least 0. |
| `--limit <n>` | `25` | URLs resolved in this run (at most 200); the output's `remaining` says how many are left. |
| `--dry-run` | – | Resolve and report without saving. |

It prints the JSON result (`refreshed`, `failed`, `skipped`, `remaining`) and exits `1` when an embed could not be resolved.

Agents and scripts use `POST /v1/projects/:pid/embeds/refresh` (agents through `call_api`).

## search

`separe search` rebuilds the full-text search index and shows its state.

```bash
npx separe-server search reindex --project 7cr5wa0e --dataset production
npx separe-server search status --project 7cr5wa0e
```

- **`reindex`**: rebuilds the [full-text search](../../guides/search.md) index from the documents, and waits until it is done. Without flags, every dataset of every project. Searches keep working during the rebuild. Every write updates the index, so run it only after restoring a database by hand.
- **`status`**: each dataset's index (`ready`, `building`, `indexing`, `stale`, `failed` or `not_built`, documents, rows, when it was built) and the engine's features. On Postgres without `pg_trgm` it says what is missing.

| Flag | Default | Meaning |
|---|---|---|
| `--project <id>` | every project | Project. |
| `--dataset <name>` | every dataset | `reindex` only, with `--project`. |
| `--json` | – | Print the result as JSON. |

Agents use the MCP tool `refresh_search_index`. Scripts use `POST /v1/projects/:pid/search/reindex` (it answers `202`) and `GET /v1/projects/:pid/search/status`.

## typegen

Generates TypeScript types from a schema, and with `--queries` the result types of the queries marked with `defineQuery()`. What it writes: [TypeScript types](../../guides/typescript.md#what-it-writes).

```bash
# In a website: the deployed schema, from the server in separe.config.ts or SEPARE_URL and SEPARE_PROJECT_ID
npx separe typegen --queries 'lib/**/*.ts' --out lib/separe.types.ts

# From a named server (needs a token with content:read)
npx separe typegen --project 7cr5wa0e --url https://cms.example.com --token "$SEPARE_READ_TOKEN" \
  --out lib/separe.types.ts

# With @separecms/server installed: from a schema JSON file, without a server
npx separe typegen --schema separe.schema.json --out lib/separe.types.ts

# On the server: from the local database
npx separe-server typegen --project 7cr5wa0e --out types.ts
```

Where the types come from depends on which CLI runs ([The engine is not in the separe package](../cli.md#the-engine-is-not-in-the-separe-package)):

- **The `separe` package (a website):** the schema deployed on the server. Run `separe schema deploy` first when `separe.config.ts` changed.
- **Where `@separecms/server` is installed:** the `schema` of the local `separe.config.ts` first, with no running server and no token. `--url`, `--project` or `--schema` pick another source.

As a `package.json` script:

```json
{ "scripts": { "typegen": "separe typegen --queries 'src/**/*.ts' --out src/lib/separe.types.ts" } }
```

Do not write `--project $SEPARE_PROJECT_ID` in such a script: the shell expands the variable before the CLI reads the `.env` file.

| Flag | Meaning |
|---|---|
| `--project <id>` | Project to read the schema from. |
| `--url <origin>` | Fetch from `GET /v1/projects/:id/schema/typescript` on a remote server. |
| `--token <secret>` | Token for the remote server. |
| `--config <file>` | The `separe.config.*` to read (default: the one in this directory). |
| `--schema <file>` | Generate from a schema JSON file (such as `separe.schema.json`) without a server. |
| `--out <file>` | Write to a file. Without it, the types go to stdout. |
| `--queries <glob>` | Also type the results of `defineQuery()` calls in matching files. |
| `--json` | Print what was generated as JSON (below). |

- **`--project`**: defaults to `projectId` in `separe.config.*`, then `SEPARE_PROJECT_ID`, unless `--schema` is given.
- **`--url`**: defaults to `api.url` in `separe.config.*`, then `SEPARE_URL`. Where `@separecms/server` is installed, a config with a `schema` wins over both: pass `--url` to read the server.
- **`--token`**: defaults to the variable named by `api.tokenEnv`, else `SEPARE_READ_TOKEN`, then `SEPARE_TOKEN`, then the stored login.
- **`--queries`**: scans matching files, relative to the current directory. Repeatable.
  - It adds a `<Name>Result` type per query, plus the `SepareQueries` map that types `client.fetch()`.
  - Quote the glob so the shell passes it unexpanded.
  - Remote mode posts the queries to `POST /v1/projects/:id/schema/typescript/queries`.
  - It exits `1` when a query cannot be read. The rest is still written.

With `--out`, the command prints one line: `✓ Wrote lib/separe.types.ts (3 queries from 2 files)`. With `--json`, it prints:

```json
{ "file": "lib/separe.types.ts", "source": "server", "queries": 3, "files": 2, "issues": [] }
```

- **`file`**: the file written, or `null` without `--out`. Then `typescript` holds the generated types.
- **`source`**: where the schema came from: `config` (the local `separe.config.*`), `server`, `schema-file` (`--schema`) or `data-directory` (this machine's data, where the server is installed).
- **`issues`**: the queries that could not be read, `{ "file", "line", "message" }` each. With `--json` they are not printed on standard error.

## documents

```bash
npx separe-server documents validate --project 7cr5wa0e --dataset production
npx separe documents query '*[_type == "post"][0..2]{_id, title}' --dataset production
npx separe documents query '*[_type == $type]' --params '{"type":"author"}' --perspective drafts
npx separe documents get post-1 post-2 --url https://cms.example.com --project $PROJECT --token $TOKEN
```

- **`validate`**: validates every **published** document with publish rules, as the project owner. Plugin validators take part. Exits `1` when there are errors.
  - Local only, so it runs with `separe-server`: `--project <id>` for the data directory.
  - `--dataset <name>` validates one dataset.
  - It prints one line per error:

    ```text
    production/broken  title.en  required: Required
    production/broken  color  type_mismatch: Expected hex colour like #ff8800, got string

    2 errors
    ```

- **`query '<GROQ>'`**: runs the query (`POST /p/:projectId/v1/data/query/:dataset`) and prints the result as JSON.
  - `--params '<JSON>'`, or `--params @file.json`.
  - `--perspective published|drafts|raw`.
- **`get <id> [<id> …]`**: fetches documents by id (`GET /p/:projectId/v1/data/doc/:dataset/:ids`). One id prints the document (or `null`), several print an array. Exits `1` when a document is missing.

`query` and `get` take `--dataset` (default `SEPARE_DATASET`, else `production`). A private dataset, drafts and private types need a token with `content:read`: `--token`, `SEPARE_READ_TOKEN` or `SEPARE_TOKEN`.

### Writing documents

```bash
npx separe documents create post.json --dry-run
npx separe documents create posts.ndjson --replace
node export.mjs | npx separe documents create - --missing --json
npx separe documents patch drafts.post-1 --set title="Hello, world" --set rating=4 --unset subtitle
npx separe documents patch post-1 patch.json --if-revision 8xY2kQ
npx separe documents publish post-1 post-2 --dry-run
npx separe documents unpublish post-1
npx separe documents delete post-1 --force
```

- **`create <file | ->`**: creates the documents of a file, or of standard input with `-`. The file is one JSON object, a JSON array of documents, or NDJSON (one document per line). Each document is written to its exact `_id` (a `create` mutation):
  - `drafts.<id>` makes a draft; publish it with `publish <id>`.
  - An `_id` without `drafts.` writes the published document, which must be valid (`content:publish`).
  - Without `_id`, the server gives the published document a new id. The answer names it.
  - An `_id` that exists fails with `409 document_exists`. **`--replace`** overwrites it (`createOrReplace`); **`--missing`** leaves it alone (`createIfNotExists`). Both need an `_id` in every document.
- **`patch <id> [<file | ->]`**: applies [patch operations](../mutations-and-actions.md#patch-operations) to that exact id. The file is one object, `{ "set": { … }, "unset": [ … ], "inc": { … }, "insert": { … } }`, without `id` or `query`.
  - **`--set path=value`** (repeat it): the value is JSON when it parses as JSON (`rating=4`, `tags=["a","b"]`, `title="4"`), else a string (`title=Hello`). The first `=` outside brackets ends the path, so `body[_key=="a1"].text=…` works.
  - **`--unset path`** (repeat it, or `a,b`).
  - **`--if-revision <rev>`**: fails with `409 revision_mismatch` when the document's `_rev` changed.
  - A `drafts.<id>` is patched with the edit action: with no draft yet, the published document is copied into a new draft first. A published id is changed in place (`content:publish`).
- **`publish <id> [<id> …]`**: publishes the drafts. Validates them with publish rules.
- **`unpublish <id> [<id> …]`**: takes the published documents down. Their content stays as drafts.
- **`delete <id> [<id> …]`**: deletes the published documents and their drafts. Documents that reference them block it (`409 reference_integrity`) unless **`--force`**. Deleted documents go to the [Trash](../../guides/drafts-and-publishing/trash.md), where they can be restored.

`publish`, `unpublish` and `delete` take published ids, without `drafts.`. They are [document actions](../mutations-and-actions.md#document-actions); `create` and `patch` of a published id are [mutations](../mutations-and-actions.md#mutations).

Every write:

- is one transaction: all documents and ids of the command are written, or none;
- takes **`--dry-run`**, which runs everything (validation, reference checks, embargoes) and saves nothing;
- takes **`--json`**, which prints the server's answer: `{ transactionId, dryRun, results, validation, warnings? }`;
- needs a token with `content:write` (drafts) or `content:publish` (published documents, `publish`, `unpublish`, `delete`): `--token` or `SEPARE_TOKEN`, not `SEPARE_READ_TOKEN`.

`create` and `patch` save an invalid draft and report its problems. **`--strict`** refuses it with `422 validation_failed` instead:

```text
✓ Created drafts.post-1
✓ Created drafts.post-2
! drafts.post-2  title  required: Required
  hint: An invalid draft is saved, but cannot be published until it is fixed; --strict refuses it instead
Saved to production (https://cms.example.com (project 7cr5wa0e)), transaction DCO1C4KViBM727E6UjUief
```

For a patch by query, release versions or other actions, use [`separe api`](#api) with the [mutate or actions route](../mutations-and-actions.md). Agents over MCP use `create_document`, `edit_document` and `run_document_actions`.

## api

Calls any route of the [HTTP API](../http-api.md). The token's permissions decide, as for any API call.

```text
separe api <METHOD> <path> [--data <JSON | @file.json | ->] [--query key=value …]
           [--out <file>] [--json]
```

```bash
# A path without a leading slash is under /v1/projects/<project>/
npx separe api GET members
npx separe api GET email/messages --query status=failed --query pageSize=20
npx separe api POST automations/weekly-digest/run --data @input.json
# An absolute route; {project} is the project id
npx separe api GET '/p/{project}/v1/data/doc/production/siteSettings'
# Where the server is installed: no --url, as the instance admin
npx separe-server api GET /v1/instance/users
```

- **`<METHOD>`**: `GET`, `POST`, `PUT`, `PATCH` or `DELETE`.
- **`<path>`**:
  - Starts with `/`: the route as the HTTP API reference writes it. `{project}` (or `:projectId`, `:pid`) becomes the project id.
  - No leading slash: under `/v1/projects/<project>/`.
  - Content routes (documents, queries, history, assets) are under `/p/<project>/v1/`, so pass them absolute. A relative `data/…` path answers `404 not_found` with a hint that shows the absolute form.
  - A `?query` in the path works like `--query`.
- **`--data`**, **`-d`**: the JSON body. Inline JSON, `@file.json`, or `-` for standard input.
- **`--query key=value`**, **`-q`**: a query parameter. Repeat it.
- **`--out <file>`**: write the answer to a file.
- **`--json`**: print an error answer as the server's error object, with every detail.

The answer is printed as formatted JSON. Other content types (CSV, NDJSON) are printed as they come.

The target follows the [target order](../cli.md#remote-and-local-targets). A `GET` also takes `SEPARE_READ_TOKEN`. Instance routes need no project. Agents over MCP use `call_api` and the named tools instead.

### Common calls

**Email** ([Email](../http-api/email.md#email))

```bash
# Send the test message
npx separe api POST email/test --data '{"to": "me@acme.com"}'
# The email log
npx separe api GET email/messages --query status=failed,bounced
# SPF, DKIM and DMARC
npx separe api POST email/domain-check --data '{"domain": "acme.com", "selector": "resend"}'
```

**Automations** ([Automations](../http-api/automations-and-webhooks.md#automations)); `validate`, `push`, `pull` and `test` are [commands](#automations)

```bash
# One automation: draft, enabled version, approval
npx separe api GET automations/lead-routing
# Activate the draft (false stops new runs)
npx separe api PATCH automations/lead-routing --data '{"enabled": true}'
# Runs, newest first
npx separe api GET automation-runs --query automationId=lead-routing --query status=failed
# Start a run
npx separe api POST automations/weekly-digest/run --data '{"input": {}}'
# Open approval tasks you may decide, then decide one
npx separe api GET tasks --query kind=automation_step --query mine=1
npx separe api POST tasks/decide \
  --data '{"ids": ["step:task_3f2a…"], "decision": "approve", "comment": "Prices checked"}'
```

**Data integrity** ([Data integrity](../../guides/data-integrity.md)). A clean-up changes published versions at once, so run it with `"dryRun": true` first.

```bash
# What stored documents hold that the schema does not describe
npx separe api GET '/p/{project}/v1/data/integrity/production' --query type=post \
  --query kinds=unknown_field,wrong_type
# What a clean-up would change
npx separe api POST '/p/{project}/v1/data/integrity/production/clean' \
  --data '{"type": "post", "kinds": ["unknown_field"], "dryRun": true}'
```

**Revision retention** ([Revision retention](../../guides/drafts-and-publishing.md#revision-retention))

```bash
# The settings and the last run (history)
npx separe api GET retention
# What a run would delete
npx separe api POST history/prune --data '{"dryRun": true, "days": 30, "keepLast": 20}'
```

**Media URLs** ([Media CDN](../../self-hosting/performance-and-caching.md#media-cdn)). After `SEPARE_MEDIA_URL` or `SEPARE_PUBLIC_URL` changed, this route recomputes the stored `url` of every public asset. Call it on the running server (`--url`).

```bash
npx separe api POST media/rewrite-urls --data '{"dryRun": true}' --url https://cms.example.com \
  --project $PROJECT --token $ADMIN_TOKEN
```

## schema and plugins

Schema, Structure and the project dashboard as code. Guides: [Content modeling](../../guides/content-modeling/deploying.md#deploying-the-schema), [Dashboards › Define the dashboard in code](../../guides/dashboards.md#define-the-dashboard-in-code).

```bash
npx separe schema diff                    # what a deploy would change
npx separe schema deploy                  # dry run, then apply
npx separe schema owner                   # show who owns the schema
npx separe schema owner live --dry-run    # hand it to the Studio and MCP
npx separe schema pull                    # the deployed schema as code or JSON
npx separe plugins list --check
```

- **`schema diff`**: compares the schema of `separe.config.ts` with a server, and prints the changes and their impact. It compares values, not the order of keys.
  - **`--exit-code`** and `--json`: for CI.
- **`schema deploy`**: runs a dry run, then applies it (`POST /v1/projects/:projectId/schema/deploy`, with a `schema:write` token). Exits `2` when blocked, `1` on errors.
  - **`--force`**: needed only when a breaking change would make existing documents fail validation. Other breaking changes deploy with a warning.
  - **`--structure <file>`**: the Structure to deploy with the schema. Default: the config's `structure`, else the default Structure.
  - **`--skip-structure`**: leave the Structure alone.
  - **`--skip-dashboard`**: leave the project dashboard alone. Without `dashboard` in the config, a deploy leaves it alone too; `dashboard: null` deploys the default dashboard. An invalid dashboard is reported with its path and exits `1`; the schema still deploys.
  - **`--takeover`**: replace a schema or a dashboard an admin took over for live editing. Without it, the deploy stops with `schema_managed_live` or `dashboard_managed_live` (exit `2`).
  - Removed fields that still hold values are listed (`fields_removed_with_data`). `diff` and `deploy` warn about data the schema would stop describing, with the count per kind ([Data integrity](../../guides/data-integrity.md)). A deploy removes nothing.
- **`schema owner [code|live] [--dry-run]`**: shows or changes who owns the schema. It needs an `admin` token.
  - `live` lets admins and agents edit the schema in the Studio and over MCP. `code` makes deploys the only way again.
  - The same as `PUT /v1/projects/:projectId/schema/owner` and the MCP tool `set_schema_owner`.
  - **`--dashboard`**: shows or changes who owns the project dashboard instead (`PUT /v1/dashboards/project/:projectId/owner`). `live` lets admins arrange it in the Studio; the definition stays.
- **`schema pull`**: writes the deployed schema as JSON, or as a TypeScript module using the define helpers (`GET /v1/projects/:projectId/schema/code`).
  - **`--format json-schema`**: the [JSON Schema](../schema/checks-and-changes.md#json-schema-export) of the stored documents.
  - **`--format structure [--out structure.json]`**: the stored [Structure](../../guides/structure.md) as JSON.
  - **`--format dashboard [--out separe.dashboard.ts]`**: the project dashboard as a `defineDashboard` module (`GET /v1/dashboards/project/:projectId/definition/code`, `schema:write`).
- **`schema import-acf <export.json> [--out schema.ts|schema.json] [--json]`**: converts an ACF (WordPress Advanced Custom Fields) field group export to types ([Migrating from WordPress](../../guides/migrating/wordpress.md)). It needs no running server, but it is a command of the server CLI ([why](../cli.md#the-engine-is-not-in-the-separe-package)):

  ```bash
  npx -p @separecms/server separe-server schema import-acf export.json --out schema.ts
  ```

  The output is `defineType` code by default, or JSON with a `.json` file or `--json`. It prints the mapping, and what was not imported.
- **`plugins list [--check]`**: compares the plugins a site declares with what the server has installed and enabled ([Plugins](../../extending/plugins.md)).

### Targets and ownership

The commands follow the [target order](../cli.md#target-order). Without a server, `separe-server` works on this machine's data directory as the instance admin; pass `--project <id>` when it holds several projects ([Content modeling: targets and flags](../../guides/content-modeling/deploying.md#targets-and-flags)).

The schema has one owner per project, `code` by default. `deploy` writes it, and the live write paths (Studio, MCP, HTTP) answer `409 schema_managed_in_code`. Form settings (notifications, origins, retention) are not part of the code, and a deploy never changes them.

### When the config cannot be loaded

When `separe.config.*` or a `--schema` module cannot be loaded, every command that reads it prints the error and a hint, and exits `1`. `separe serve` does the same.

```text
✖ Could not load /site/separe.config.ts: Cannot find package 'separe-plugin-seo' imported from /site/separe.config.ts
  hint: Install the package where separe.config.ts lives: cd /site && npm install separe-plugin-seo
```

![separe schema deploy --dry-run in a website folder: the config file, the server and project, no schema changes, the Structure that would be updated and "Dry run: nothing was saved"](../../images/cli-schema-deploy.webp)

## routes

```bash
npx separe routes pull --out separe.routing.json
npx separe-server routes rebuild --project <id>
```

- **`pull`**: writes the public routing snapshot that `createSepareProxy()` reads ([URLs and routing](../../guides/urls-and-routing.md#9-nextjs)). It follows the [target order](../cli.md#target-order) and takes `--site`, `--dataset` and `--out` (default stdout).
- **`rebuild`**: re-syncs the route index of every dataset. Server only.

## firewall

```bash
npx separe firewall pull --out separe.firewall.json
# The curated user-agent lists in use (version, source, sizes)
npx separe-server firewall lists
# Apply a lists document
npx separe-server firewall lists update --file lists.json
# Download SEPARE_FIREWALL_LISTS_URL
npx separe-server firewall lists update
# Public list sources: which are selected, the last check and apply
npx separe-server firewall lists sources
# Or: set none
npx separe-server firewall lists sources set ai-robots-txt,crawler-user-agents
npx separe-server firewall lists update --from-sources --dry-run
# Block a client on this server: see what it would match, then block it
npx separe firewall block 203.0.113.66 --duration 24h --reason "Password spraying" --dry-run
npx separe firewall block 203.0.113.0/24 --duration permanent
# Every ban of every scope
npx separe firewall bans
npx separe firewall unblock 203.0.113.66
```

- **`pull`**: writes the project's website rule snapshot, with presets expanded and lists inlined. It needs a read token and follows the [target order](../cli.md#target-order). A static or edge website bundles the file as `fallbackSnapshot` of [`withSepareFirewall`](../../self-hosting/firewall.md#bundled-snapshots-for-static-and-edge-sites).
  - **`--out <file>`**: the output file. Default stdout.
- **`lists update`**: runs on the CMS host against its data directory. A running server picks the new lists up within a minute ([Curated list updates](../../self-hosting/firewall.md#curated-list-updates)). Over HTTP and MCP: `POST /v1/instance/firewall/lists` and `update_firewall_lists`.
  - **`--file <path>`**: the lists document to apply.
  - **`--reset`**: go back to the lists built into this release.
  - **`--force`**: accept a version that is not newer than the active one.
  - **`--from-sources`**: download the selected public sources, show the change per list and apply it.
  - **`--dry-run`**: validate and print the change without storing it.
- **`lists sources`** and **`lists sources set`**: the [public list sources](../../self-hosting/firewall.md#public-list-sources) (ai.robots.txt, crawler-user-agents). Changes are in the instance audit log with the actor `cli`.
- **`block <address|range>`**: stops a client on this server, like **Block…** in [Live traffic](../../self-hosting/firewall.md#live-traffic). It runs on the CMS host against its data directory. A running server picks up a permanent block within a minute; it sees a ban at once with `SEPARE_FIREWALL_SHARED=sqlite` ([Several processes on one host](../../self-hosting/firewall.md#several-processes-on-one-host)), and otherwise on its next start. Block from the Studio or the API to act on a running server at once. Over HTTP and MCP: `POST /v1/instance/firewall/block` and `block_client`.
  - **`--duration 1h|24h|7d|permanent`**: default `24h`. A timed block is a ban; `permanent` adds the target to the scope's `blocked-clients` rule.
  - **`--scope instance|<project id>`**: default `instance`, every project.
  - **`--reason <text>`**: shown in **Bans** and the audit log.
  - **`--mode enforce|monitor`**: turns the scope's firewall on when it is off. Without it, a block on an off firewall refuses nothing yet, and the command says so.
  - **`--dry-run`**: prints what the block would have matched in the last 24 hours, and changes nothing.
  - **`--json`**: the result as JSON.
- **`unblock <address|range>`**: lifts the ban and the `blocked-clients` entry (`--scope`, `--dry-run`). Exit code 1 when nothing covers the target.
- **`bans`**: every ban of every scope, with its reason, end and refused requests (`--json`).
- Changes are in the instance audit log with the actor `cli`.

## automations

Automations as code. Definitions live in the site repository as `automations/<id>.json`; see [Automations: config as code](../../guides/automations.md#config-as-code).

```bash
# Offline: every automations/*.json (no server needed; exit 1 on errors)
npx separe-server automations validate
npx separe-server automations pull --url https://cms.example.com --project $PROJECT --token $TOKEN
# What would be created or updated
npx separe-server automations push --dry-run
# Save changed drafts, then enable them
npx separe-server automations push --enable
npx separe-server automations test lead-routing --sample '{"submission":{"budget":20000}}'
npx separe-server automations test automations/unpublish-past-events.json --document event-42
```

Subcommands:

- **`pull`**: write each draft to `<dir>/<id>.json`, with stable formatting. Unchanged files are not rewritten.
- **`push [files…]`**: validate every file, then save the changed ones as drafts with `ifVersion`. Nothing is pushed when one file is invalid.
- **`validate [files…]`**: static validation, offline.
- **`test <id|file.json>`**: a dry run of a saved automation or a local file, with `--document <id>` or `--sample <JSON|file.json>`. Exits 1 when the run fails.

Lists, single automations, enabling, runs and approval tasks are routes: use [`separe api`](#common-calls).

| Flag | Meaning |
|---|---|
| `--dir <path>` | Directory of definitions. |
| `--dry-run` | `push`: report, save nothing (the server still validates). |
| `--enable` | `push`: enable each pushed automation. |
| `--json` | `test`: print the run as JSON. |
| `--url`, `--project`, `--token` | A remote server. |
| `--project` | Local: this machine's data directory. |
| `--config <file>` | The `separe.config.*` to read `automations`, `api` and `projectId` from. |

- **`--dir`**: default `automations` in `separe.config.*`, else `./automations`. Positional file paths win over it.
- **`--config <file>`**: the `separe.config.*` to read `automations`, `api` and `projectId` from.
- **Permissions**: `pull` needs `automations:read`, `push` and `test` need `automations:write`.
- **Local**: without `--url`, this machine's data directory, as the instance admin.

## i18n

`i18n extract` finds UI dictionary keys in a website's source code and registers the new ones ([Auto-register strings from your frontend](../../guides/localization.md#auto-register-strings-from-your-frontend)).

```bash
npx separe-server i18n extract src --dry-run   # new, existing and unused keys; registers nothing
npx separe-server i18n extract src             # also registers the new keys (status "new", source "extract")
npx separe-server i18n extract app components --functions t,translate --lang de --json
```

- It scans `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`, `.astro`, `.svelte` and `.vue` files under the paths (default: the current directory). It skips `node_modules`, hidden folders, build output and comments.
- It reads calls such as `t('key')`, `t('key', params, 'Fallback')`, `i18n.t('key', 'Fallback')`, `t('key', { defaultValue: 'Fallback', name })` and `$t('key')`. The object's property names become the key's params.
- It warns about calls with a dynamic key, invalid keys, and keys with different fallbacks. Unused keys are listed, never deleted.

| Flag | Meaning |
|---|---|
| `--dry-run` | Print only. Register nothing. |
| `--functions a,b` | Translation function names (default `t`, `i18n.t`, `$t`). |
| `--ext .ts,.vue` | File extensions to scan. |
| `--lang <id>` | Language of the fallback texts (default: the project's default language). |
| `--unused` | List every unused key (otherwise the first 20). |
| `--json` | Print `{ files, dryRun, new, created, existing, unused, dynamic, invalid, conflicts }`. |

- **Local**: without `--url`, this machine's data directory, as the instance admin.
- **Permissions**: registering needs `dictionary:register` (or `content:publish`). Listing existing and unused keys also needs `content:read`. Without it, `unused` is `null`.
- Keys are sent in batches of 100 through `POST /p/:pid/v1/i18n/dictionary/missing`, so the [limits](../http-api/sites-and-localization.md#ui-dictionary) apply.
