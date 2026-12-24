---
updated: 2026-12-24
---

# CLI: code and content

The commands a website or plugin repository runs against a project: deploy the repository's parts and pull them back, the schema as code, TypeScript types, documents, media uploads, digests and any API route.

How to run the CLI, the options every command takes, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [deploy](#deploy)
- [pull](#pull)
- [schema](#schema)
- [typegen](#typegen)
- [graphql](#graphql)
- [documents](#documents)
- [media](#media)
- [digest](#digest)
- [api](#api)

## deploy

Makes the server match this repository. One command sends every part the repository has, after checking all of them.

```bash
# What would change, and every problem; nothing is saved
npx separe deploy --dry-run
# Check every part, then save
npx separe deploy
# Some parts only; no question (CI)
npx separe deploy --only schema,settings --yes
# CI: exit 1 when the server differs from the repository
npx separe deploy --dry-run --exit-code
```

The parts, and when a part runs:

- **`schema`**: `schema` in `separe.config.*`, with the Structure and the project dashboard ([schema](#the-schema-part)).
- **`settings`**: a settings file, `separe.settings.json` or the file `settings` names in the config ([settings](#the-settings-part)).
- **`automations`**: automation files in `./automations`, or `automations` in the config ([automations](#the-automations-part)).
- **`dictionary`**: `i18n.extract` in the config ([dictionary](#the-dictionary-part)).
- **`plugins`**: `plugins` in the config. Compared only ([plugins](#the-plugins-part)).

How it runs:

1. **Plan.** Every part is checked first, with the server's own dry runs. The output has one section per part: what would change (`+` new, `~` changed, `-` cleared, `=` unchanged) and every problem.
2. **Stop on a problem.** While one part has a problem, nothing is saved, not even the parts that are fine. The command ends with `✖ Nothing was saved` and a `Next:` line.
3. **Confirm settings.** A settings change can change access and webhooks, so it asks first on a terminal. Without a terminal, or with `--json`, it needs `--yes` (`confirmation_required` otherwise, [Confirmations](../cli.md#confirmations)).
4. **Save**, in the order the parts depend on: the schema first, then the settings, the automations and the dictionary.

With nothing to change, it prints `Everything is up to date.` and exits `0`.

Flags:

- **`--only <parts>`**: only these parts, comma separated. Default: every part this repository has. A part named here that the repository does not have stops with `nothing_to_deploy` and says how to add it.
- **`--dry-run`**: plan every part and save nothing.
- **`--exit-code`**: with `--dry-run`, exit `1` when something would change or a plugin differs. For CI.
- **`--force`**: schema: also changes that drop fields with data.
- **`--takeover`**: schema: take back a schema or dashboard an admin is editing live ([Targets and ownership](#targets-and-ownership)).
- **`--yes`**, **`-y`**: settings: apply without the question.
- **`--json`**: `{ dryRun, parts: { schema, settings, automations, dictionary, plugins }, changed, problems }`, and `saved` after a deploy.

The schema flags of [`schema deploy`](#schema) work here too: `--schema <file>`, `--structure <file>`, `--skip-structure` and `--skip-dashboard`.

The token must be able to write each part: `schema:write` for the schema, `admin` for the settings, `automations:write` for automations, `dictionary:register` (or `content:publish`) for the dictionary. The target follows the [target order](../cli.md#target-order). Where the server is installed and no server is named, `deploy` works on this machine's data as the instance admin.

Exit codes:

- `0`: saved, up to date, or a dry run without `--exit-code`.
- `1`: a problem, an error, or (with `--dry-run --exit-code`) a difference.
- `2`: blocked: a live schema or dashboard without `--takeover`, or a breaking schema change without `--force`.

Error codes: `nothing_to_deploy`, `bad_flag` (an unknown part in `--only`), `confirmation_required`, `invalid_settings_file`, `invalid_automation`, and the schema's own (`schema_managed_live`, `dashboard_managed_live`, `fields_removed_with_data`).

### The schema part

The same step as [`schema deploy`](#schema): the schema of `separe.config.*`, its Structure (config `structure`) and the project dashboard (config `dashboard`). The plan shows the changes and their impact, the owner (`code` or `live`), and data the schema would stop describing. A deploy removes nothing.

### The settings part

The project's settings as one JSON file: settings, plugin options, custom roles, webhooks, form settings, AI settings, data retention and shared saved views. It never holds a secret. Guide: [Settings as code](../../guides/settings-as-code.md).

- The file is `separe.settings.json` next to `separe.config.*`, or the path in `settings` of the config. [`separe pull settings`](#pull) writes it.
- The plan prints one line per value: `~` changed, `+` new, `-` cleared.
- A file with problems lists each one with its `Next:` line (`invalid_settings_file`). Nothing is changed.
- It merges: keys the file leaves out stay, and `null` clears one. Plugins, roles, webhooks, forms and views are created or updated, never deleted.
- It needs an admin token. Over HTTP the same is `GET` and `PUT /v1/projects/:projectId/settings-file`.
- Over HTTP with a token, applying the file always waits for a person: the server answers `202` with `{ status: "approval_required", approval: { id, … } }`, and the change waits in the project's Inbox ([Agent boundaries](../permissions.md#agent-boundaries)).

To apply one project's setup to another, deploy the same file with another `--project`:

```bash
npx separe deploy --only settings --project $CLIENT_B --yes
```

### The automations part

Automations as code. Each definition is one JSON file in the repository. Guide: [Automations: config as code](../../guides/automations.md#config-as-code).

- **Where:** `./automations/<id>.json`, next to `separe.config.*`. `automations` in the config names another folder, or holds the definitions themselves (an array).
- **Checks:** every definition is checked before anything is saved: by the engine on this machine where the server is installed, and always by the server's dry run (plugin step types, credentials, the schema). Two files with the same `id` are a problem.
- **Save:** a new or changed definition is saved as the automation's draft, with `ifVersion`.
- **Enable:** a file with `"enabled": true` enables the automation, and its new version when the draft changed. Enabling may wait for an approval; the output says so.
- **Never deleted:** an automation the repository does not have stays on the server.

The plan prints one line per automation: `+` create, `~` update or enable, `=` unchanged. Runs, lists and approval tasks are routes: use [`separe api`](#common-calls) or the MCP tools.

```bash
npx separe pull automations                       # the server's drafts as files
npx separe deploy --only automations --dry-run    # check them
npx separe api POST automations/dry-run --data '{"id": "lead-routing", "sample": {"submission": {"budget": 20000}}}'
```

### The dictionary part

Registers the UI dictionary keys a website's code uses ([Auto-register strings from your frontend](../../guides/localization.md#auto-register-strings-from-your-frontend)). It runs when the config has `i18n.extract`:

```ts
// separe.config.ts
export default defineConfig({
  // …
  i18n: { extract: { paths: ['src'], functions: ['t', 'i18n.t'], lang: 'en' } },
})
```

`extract: true` takes every default. The options:

- **`paths`**: the folders and files to scan. Default: the folder of the config.
- **`functions`**: the translation function names. Default `t`, `i18n.t` and `$t`.
- **`ext`**: the file extensions to scan. Default `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`, `.astro`, `.svelte` and `.vue`.
- **`lang`**: the language of the fallback texts. Default: the project's default language.
- **`unused`**: list every key the code does not use. Default: the first 10.

What it does:

- It skips `node_modules`, hidden folders, build output and `.d.ts` files. Only files that call one of the functions are sent.
- The server reads the calls: `t('key')`, `t('key', params, 'Fallback')`, `i18n.t('key', 'Fallback')`, `t('key', { defaultValue: 'Fallback', name })` and `$t('key')`. The object's property names become the key's params.
- The plan lists the new keys with their fallback and place, and warns about dynamic keys, invalid keys and keys with different fallbacks.
- Keys in the dictionary that the code does not use are listed, never deleted. Listing them needs `content:read`.
- A deploy registers the new keys (status `new`, source `extract`). It needs `dictionary:register` (or `content:publish`).

The files go in batches through `POST /p/:pid/v1/i18n/dictionary/missing`, so its [limits](../http-api/sites-and-localization.md#ui-dictionary) apply.

```bash
npx separe deploy --only dictionary --dry-run    # new and unused keys; registers nothing
```

### The plugins part

Compares the `plugins` of `separe.config.*` with the plugins the server has installed and enabled, by name and version ([Plugins](../../extending/plugins.md)). It prints a table and one warning per difference. It changes nothing: install and enable plugins on the server. `--dry-run --exit-code` exits `1` when a plugin differs.

## pull

The reverse of [`deploy`](#deploy): writes a part of the server into this repository. The schema is pulled with [`separe schema pull`](#schema).

```bash
npx separe pull settings
npx separe pull automations
npx separe pull routes --out separe.routing.json
npx separe pull firewall --out separe.firewall.json
```

The parts:

- **`settings`**: the project's settings file (`GET /v1/projects/:projectId/settings-file`). Default file: `separe.settings.json`, or the path in `settings` of the config. It never holds a secret. It needs an admin token.
- **`automations`**: every automation's draft into `<folder>/<id>.json`, with stable formatting. A file gets `"enabled": true` when the automation is on. Unchanged files are not rewritten. Default folder: `./automations`, or `automations` of the config. It needs `automations:read`.
- **`routes`**: the public routing snapshot that `createSepareProxy()` reads ([URLs and routing](../../guides/urls-and-routing.md#9-nextjs)). Default file: `separe.routing.json`. `--site <id>` limits it to one site of the project. It needs a read token.
- **`firewall`**: the project's website rule snapshot, with presets expanded and lists inlined. Default file: `separe.firewall.json`. A static or edge website bundles it as `fallbackSnapshot` of [`withSepareFirewall`](../../self-hosting/firewall.md#bundled-snapshots-for-static-and-edge-sites). It needs a read token.

Flags:

- **`--out <path>`**: the file or folder to write. `-` writes to standard output; the status line then goes to standard error.
- **`--site <id>`**: `routes` only.
- **`--dataset <name>`**: `routes`: the dataset. Default `SEPARE_DATASET`, else `production`.
- **`--json`**: what was written: `{ part, file, … }`, and for `automations` `{ part, folder, written, unchanged }`. With `--out -` standard output holds only the part itself.

The target follows the [target order](../cli.md#target-order). `routes` and `firewall` try `SEPARE_READ_TOKEN` before `SEPARE_TOKEN`.

## schema

Schema, Structure and the project dashboard as code. [`separe deploy`](#deploy) runs the same deploy together with the repository's other parts. Guides: [Content modeling](../../guides/content-modeling/deploying.md#deploying-the-schema), [Dashboards › Define the dashboard in code](../../guides/dashboards.md#define-the-dashboard-in-code).

```bash
npx separe schema diff                    # what a deploy would change, and who owns the schema
npx separe schema deploy --dry-run        # the plan only
npx separe schema deploy                  # apply it
npx separe schema pull --format ts --out schema.ts
```

- **`schema diff`**: compares the schema of `separe.config.ts` with a server, and prints the changes and their impact. It compares values, not the order of keys. The first line names the owner: `code` (deployed from code) or `live` (edited in the Studio or over MCP).
  - **`--exit-code`** and `--json`: for CI. `--exit-code` exits `1` when there are changes.
- **`schema deploy`**: runs a dry run, then applies it (`POST /v1/projects/:projectId/schema/deploy`, with a `schema:write` token). Exits `2` when blocked, `1` on errors.
  - **`--force`**: needed only when a breaking change would make existing documents fail validation. Other breaking changes deploy with a warning.
  - **`--structure <file>`**: the Structure to deploy with the schema. Default: the config's `structure`, else the default Structure.
  - **`--skip-structure`**: leave the Structure alone.
  - **`--skip-dashboard`**: leave the project dashboard alone. Without `dashboard` in the config, a deploy leaves it alone too; `dashboard: null` deploys the default dashboard. An invalid dashboard is reported with its path and exits `1`; the schema still deploys.
  - **`--takeover`**: replace a schema or a dashboard an admin took over for live editing. Without it, the deploy stops with `schema_managed_live` or `dashboard_managed_live` (exit `2`), and the `Next:` line says how to keep the live changes first.
  - Removed fields that still hold values are listed (`fields_removed_with_data`). `diff` and `deploy` warn about data the schema would stop describing, with the count per kind ([Data integrity](../../guides/data-integrity.md)). A deploy removes nothing.
- **`schema pull`**: writes the deployed schema as JSON, or as a TypeScript module using the define helpers (`GET /v1/projects/:projectId/schema/code`). Default: standard output; `--out <file>` writes a file.
  - **`--format ts`**: `defineType` and `defineForm` code for `separe.config.ts`.
  - **`--format json`**: the stored schema.
  - **`--format json-schema`**: the [JSON Schema](../schema/checks-and-changes.md#json-schema-export) of the stored documents.
  - **`--format structure`**: the stored [Structure](../../guides/structure.md) as JSON.
  - **`--format dashboard`**: the project dashboard as a `defineDashboard` module (`GET /v1/dashboards/project/:projectId/definition/code`, `schema:write`).
  - **`--json`** with `--out`: `{ file, format, version, types }`. Without `--out`, the code of `ts` and `dashboard` is in the field `code`; the other formats are JSON already.

All three take `--schema <file>` to read the schema from another file than `separe.config.*`.

To convert an ACF (WordPress) field group export to types, use [`separe migration import-acf`](data.md#migration).

### Targets and ownership

The commands follow the [target order](../cli.md#target-order). Without a server, `separe-server` works on this machine's data directory as the instance admin; pass `--project <id>` when it holds several projects ([Content modeling: targets and flags](../../guides/content-modeling/deploying.md#targets-and-flags)).

The schema has one owner per project. New projects start `live`; the first `deploy` makes code the owner:

- **`code`**: `deploy` writes it, and the live write paths (Studio, MCP, HTTP) answer `409 schema_managed_in_code`.
- **`live`**: admins and agents edit it in the Studio and over MCP. `schema diff` shows it. A deploy stops with `409 schema_managed_live` until you pass `--takeover`, which makes the schema managed in code again. An admin hands a code schema to `live` with `PUT /v1/projects/:projectId/schema/owner` or the MCP tool `set_schema_owner`.
- A new project's first deploy takes the schema over without `--takeover`, while nothing was modeled live.

The project dashboard has its own owner the same way (`PUT /v1/dashboards/project/:projectId/owner`). Form settings (notifications, origins, retention) are not part of the code, and a deploy never changes them.

### When the config cannot be loaded

When `separe.config.*` or a `--schema` module cannot be loaded, every command that reads it prints the error and a `Next:` line, and exits `1`. `separe serve` does the same.

```text
✖ Could not load /site/separe.config.ts: Cannot find package 'separe-plugin-seo' imported from /site/separe.config.ts
  Next: Install the package where separe.config.ts lives: cd /site && npm install separe-plugin-seo
```

![separe schema deploy --dry-run in a website folder: the config file, the server and project, no schema changes, the Structure that would be updated and "Dry run: nothing was saved"](../../images/cli-schema-deploy.webp)

## typegen

Generates TypeScript types from a schema, and with `--queries` the result types of the queries marked with `defineQuery()`. What it writes: [TypeScript types](../../guides/typescript.md#what-it-writes).

```bash
# In a website: the deployed schema, from the server in separe.config.ts or SEPARE_URL and SEPARE_PROJECT_ID
npx separe typegen --queries 'lib/**/*.ts' --out lib/separe.types.ts

# From a named server (needs a token with content:read)
npx separe typegen --project 7cr5wa0e --url https://cms.example.com --token "$SEPARE_READ_TOKEN" \
  --out lib/separe.types.ts

# Where the server is installed: from a schema JSON file, without a server
npx separe-server typegen --schema separe.schema.json --out lib/separe.types.ts

# On the server: from the local database
npx separe-server typegen --project 7cr5wa0e --out types.ts
```

Where the types come from depends on which CLI runs ([The engine is not in the separe package](../cli.md#the-engine-is-not-in-the-separe-package)):

- **The `separe` package (a website):** the schema deployed on the server. Run `separe deploy` first when `separe.config.ts` changed.
- **Where `@separecms/server` is installed:** the `schema` of the local `separe.config.ts` first, with no running server and no token. `--url`, `--project` or `--schema` pick another source.

As a `package.json` script:

```json
{ "scripts": { "typegen": "separe typegen --queries 'src/**/*.ts' --out src/lib/separe.types.ts" } }
```

Do not write `--project $SEPARE_PROJECT_ID` in such a script: the shell expands the variable before the CLI reads the `.env` file.

Flags:

- **`--out <file>`**: write to a file. Without it, the types go to standard output.
- **`--queries <glob>`**: also type the results of `defineQuery()` calls in matching files, relative to the current directory. Repeatable; quote the glob so the shell passes it unexpanded.
  - It adds a `<Name>Result` type per query, plus the `SepareQueries` map that types `client.fetch()`.
  - Remote mode posts the queries to `POST /v1/projects/:id/schema/typescript/queries`.
  - It exits `1` when a query cannot be read. The rest is still written.
- **`--schema <file>`**: generate from a schema JSON file (such as `separe.schema.json`) without a server. Server CLI only.
- **`--json`**: print what was generated as JSON (below).

The target:

- **`--project`**: defaults to `projectId` in `separe.config.*`, then `SEPARE_PROJECT_ID`, unless `--schema` is given.
- **`--url`**: defaults to `api.url` in `separe.config.*`, then `SEPARE_URL`. Remote mode reads `GET /v1/projects/:id/schema/typescript`. Where `@separecms/server` is installed, a config with a `schema` wins over both: pass `--url` to read the server.
- **`--token`**: defaults to the variable named by `api.tokenEnv`, else `SEPARE_READ_TOKEN`, then `SEPARE_TOKEN`, then the stored login.

With `--out`, the command prints one line: `✓ Wrote lib/separe.types.ts (3 queries from 2 files)`. With `--json`, it prints:

```json
{ "file": "lib/separe.types.ts", "source": "server", "queries": 3, "files": 2, "issues": [] }
```

- **`file`**: the file written, or `null` without `--out`. Then `typescript` holds the generated types.
- **`source`**: where the schema came from: `config` (the local `separe.config.*`), `server`, `schema-file` (`--schema`) or `data-directory` (this machine's data, where the server is installed).
- **`issues`**: the queries that could not be read, `{ "file", "line", "message" }` each. With `--json` they are not printed on standard error.

## graphql

`separe graphql schema` prints the [GraphQL](../../guides/graphql.md) schema of a project, for an editor or a code generator. The project needs the **GraphQL API** module on.

```bash
# In a website: from the server in separe.config.ts or SEPARE_URL and SEPARE_PROJECT_ID
npx separe graphql schema --out schema.graphql

# On the server: from the local database
npx separe-server graphql schema --project 7cr5wa0e --out schema.graphql
```

The schema has the types and fields that the token may read. It needs `content:read`, or no token when the project publishes its schema (`exposeSchema`). Without `--url` on the server, you read as the instance admin.

Flags:

- **`--out <file>`**: write to a file. Without it, the schema goes to standard output.
- **`--dataset <name>`**: defaults to `dataset` in `separe.config.*`, then `SEPARE_DATASET`, then `production`.
- **`--url`**, **`--project`**, **`--token`**: as for [typegen](#typegen). The token defaults to `SEPARE_TOKEN`, then `SEPARE_READ_TOKEN`, then the stored login.
- **`--json`**: `{ "file", "dataset", "warnings" }`, and `sdl` with the schema when there is no `--out`.

A type or a field that cannot be in the schema is named on standard error (`Left out: …`), and in `warnings` with `--json`. The command still succeeds.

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
    ✖ production/broken  title.en  required: Required
    ✖ production/broken  color  type_mismatch: Expected hex colour like #ff8800, got string

    2 errors in 1 published document of 24
    ```

  - `--json`: `{ valid, documents, errors: [{ dataset, id, path, code, message }] }`. `documents` is how many were checked.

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
  Next: An invalid draft is saved, but cannot be published until it is fixed; --strict refuses it instead
Saved to production (https://cms.example.com (project 7cr5wa0e)), transaction DCO1C4KViBM727E6UjUief
```

For a patch by query, release versions or other actions, use [`separe api`](#api) with the [mutate or actions route](../mutations-and-actions.md). Agents over MCP use `create_document`, `edit_document` and `run_document_actions`.

## media

`separe media upload <file> [<file> …]` uploads each file to the media library and prints its asset id, the id an image or file field references. It needs `assets:write` on the dataset.

```bash
npx separe media upload hero.jpg team.png --alt "The team at the harbour"
npx separe media upload brochure.pdf --folder "Brand/Print" --json
```

```text
✓ image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-jpg  hero.jpg
✓ image-5c1d9e0a…-800x800-png  team.png (already in the library)
2 of 2 uploaded to production (https://cms.example.com (project 7cr5wa0e))
```

- Images (`.jpg`, `.jpeg`, `.png`, `.webp`, `.avif`, `.gif`, `.svg`) become image assets, other files file assets.
- **`--kind image|file`**: choose instead of the extension.
- **`--alt <text>`**, **`--title <text>`**: the alt text and title of every file in the call.
- **`--folder <path or id>`**: put new files in a [media folder](../../guides/images-and-media/library.md#folders), `"Brand/Print"` or its `fld_…` id. An unknown folder fails before anything is stored.
- **`--dataset <name>`**: default `SEPARE_DATASET`, else `production`.
- **`--json`**: one entry per file, `{ file, id, url, deduplicated, document }`, or `{ file, error: { code, message, hint } }`.

Rules:

- The same bytes uploaded again give the existing asset (`deduplicated`).
- Every file is read before the first upload, so a wrong path uploads nothing.
- A file the server refuses is reported, and the others still go up. The command then exits `1`.
- There is no dry run.

Over HTTP each file is `POST /p/:projectId/v1/assets/images/:dataset` or `…/files/:dataset`.

The server makes the image sizes websites ask for on its own: after uploads, publishes, imports, restores and promotions ([Sizes before the first visitor](../../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)). To make them for chosen images at once, call `POST /p/:projectId/v1/assets/:dataset/warm` ([HTTP API](../http-api/assets.md)).

## digest

`separe digest list | preview | send` works with the [digests](../../guides/digests.md) of the notifications module: of the project (default), of an organization (`--org <id>`) or of the server (`--instance`). It needs an admin token of the project, an organization administrator for `--org` and an instance admin for `--instance`; without `--url` it runs on this machine's data as the instance admin.

```bash
npx separe digest list
npx separe digest preview dig_8f2k1x --as usr_4hq9m2
npx separe digest send dig_8f2k1x --dry-run
npx separe digest send dig_8f2k1x --yes
```

```text
Weekly editorial digest           5 sections  next 2026-12-21 07:00 UTC       dig_8f2k1x
Daily agent report                5 sections  next 2026-12-18 06:00 UTC       dig_3m0p7a
```

- **`list`**: each digest with its sections, its next run (or `off`, `paused`) and its id. A line above says when every digest of the place is paused.
- **`preview <id>`**: the subject, the period in the zone that copy follows, each section's outcome (`shown`, `empty`, `hidden`, `unavailable`, `error`) and the email as Markdown.
  - **`--as <user id>`**: as this recipient, with their access and time zone.
  - **`--html`**: print the email's HTML instead.
- **`send <id> --dry-run`**: every recipient and what would happen (`would_send`, `skipped_empty`, `opted_out`, `unreachable`); nothing is sent.
- **`send <id> --yes`**: send it to every recipient now. Without `--yes` the command stops with `confirmation_required`. A paused digest answers `notifications_paused`.
- **`--json`**: the API's answer.

Over HTTP these are `GET …/digests`, `POST …/digests/:id/preview` and `POST …/digests/:id/send` under `/v1/projects/:projectId`, `/v1/organizations/:organizationId` or `/v1/instance` ([HTTP API: digests](../http-api/email.md#digests)).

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
  - Content routes (documents, queries, history, assets) are under `/p/<project>/v1/`, so pass them absolute. A relative `data/…` path answers `404 not_found` with a `Next:` line that shows the absolute form.
  - A `?query` in the path works like `--query`.
- **`--data`**, **`-d`**: the JSON body. Inline JSON, `@file.json`, or `-` for standard input.
- **`--query key=value`**, **`-q`**: a query parameter. Repeat it.
- **`--out <file>`**: write the answer to a file.
- **`--json`**: print an error answer as the server's error object, with every detail.

The answer is printed as formatted JSON. Other content types (CSV, NDJSON) are printed as they come. An error answer exits `1`.

The target follows the [target order](../cli.md#remote-and-local-targets). A `GET` also takes `SEPARE_READ_TOKEN`. Instance routes need no project. Agents over MCP use `call_api` and the named tools instead.

### Common calls

**Automations** ([Automations](../http-api/automations-and-webhooks.md#automations)). Definitions as files are the automations part of [`deploy`](#the-automations-part) and [`pull automations`](#pull).

```bash
# Every automation, then one: draft, enabled version, approval
npx separe api GET automations
npx separe api GET automations/lead-routing
# A dry run of the saved draft, with a sample or a document (the MCP tool test_automation does the same)
npx separe api POST automations/dry-run --data '{"id": "lead-routing", "sample": {"submission": {"budget": 20000}}}'
npx separe api POST automations/dry-run --data '{"id": "unpublish-past-events", "documentId": "event-42"}'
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

**Preview links** ([Preview links](../../guides/preview-links.md), [HTTP API: preview links](../http-api/documents.md#preview-links)). Links that show a draft, or a whole content release, to someone without an account. The project's **Who can share** must let the token make links ([Who can share](../../guides/preview-links.md#who-can-share)), and the token needs `preview:share`. Agents use the MCP tools `create_preview_link`, `list_preview_links`, `update_preview_link` and `revoke_preview_links`.

```bash
# Make a link (expiresInDays within the project's longest expiry; default 7 days)
npx separe api POST preview-links --data '{"document": "editing-in-two-passes", "label": "Jana, legal", "expiresInDays": 7}'
npx separe api POST preview-links --data '{"release": "rel_…", "expiresInDays": 3}'
# The links of one document, active or expiring
npx separe api GET preview-links --query document=editing-in-two-passes --query status=active,expiring
# A new expiry, counted from now
npx separe api PATCH preview-links/plk_… --data '{"expiresInDays": 14}'
# Turn links off for good
npx separe api POST preview-links/revoke --data '{"ids": ["plk_…"]}'
```

**Routes** ([URLs and routing](../../guides/urls-and-routing.md)). The routing snapshot for the website is [`separe pull routes`](#pull).

```bash
# Re-sync the route index of every dataset
npx separe api POST routes/rebuild
```

**Email** ([Email](../http-api/email.md#email))

```bash
# Send the test message
npx separe api POST email/test --data '{"to": "me@acme.com"}'
# The email log
npx separe api GET email/messages --query status=failed,bounced
# SPF, DKIM and DMARC
npx separe api POST email/domain-check --data '{"domain": "acme.com", "selector": "resend"}'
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
```

Pruning is Studio only: `POST history/prune` answers `403 studio_only` to the CLI ([Agent boundaries](../permissions.md#agent-boundaries)).

**Image sizes** ([Sizes before the first visitor](../../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)). The server makes them by itself; this makes them for chosen images at once.

```bash
npx separe api POST '/p/{project}/v1/assets/production/warm' --data '{"documentId": "post-launch", "dryRun": true}'
```

**Media URLs** ([Media CDN](../../self-hosting/performance-and-caching.md#media-cdn)). After `SEPARE_MEDIA_URL` or `SEPARE_PUBLIC_URL` changed, this route recomputes the stored `url` of every public asset. Call it on the running server (`--url`).

```bash
npx separe api POST media/rewrite-urls --data '{"dryRun": true}' --url https://cms.example.com \
  --project $PROJECT --token $ADMIN_TOKEN
```
